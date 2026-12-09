'use client'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { Canvas, useThree, type ThreeEvent } from '@react-three/fiber'
import { OrbitControls } from '@react-three/drei'
import {
  STUDIO_BLENDER_VERTEX_INDEX_ATTR,
  expandBlenderVerticesToBrowser,
  type StudioVertexSelection,
} from '@virvixr/shared'
import {
  applyVertexSelection,
  buildPromptSelection,
  findNearestVertex,
  selectVerticesInBox,
  selectVerticesInBrush,
  type ProjectedVertex,
  type ScreenBox,
  type VertexSelectionMode,
  type VertexSelectionTool,
} from '@/lib/studio-selection'
import { useI18n } from '@/lib/i18n/context'

type LoadedClayMesh = {
  objectName: string
  geometry: THREE.BufferGeometry
  positions: Float32Array
  normals: Float32Array | null
  blenderIndices: Float32Array
  center: THREE.Vector3
  radius: number
}

type Props = {
  meshUrl: string
  category: string
  bodyShape: 'male' | 'female'
  revision?: number
  disabled?: boolean
  initialSelection?: StudioVertexSelection | null
  onAttachSelection: (selection: StudioVertexSelection) => void
  onRefreshMesh: () => Promise<void>
  onClose: () => void
}

function extractClayMesh(scene: THREE.Object3D): LoadedClayMesh | null {
  scene.updateWorldMatrix(true, true)
  let picked: THREE.Mesh | null = null
  let bestCount = -1
  scene.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      const m = obj as THREE.Mesh
      const pos = m.geometry?.getAttribute('position')
      if (pos && pos.count > bestCount) {
        picked = m
        bestCount = pos.count
      }
    }
  })
  if (!picked) return null
  const mesh = picked as THREE.Mesh
  const geom = mesh.geometry.clone()
  geom.applyMatrix4(mesh.matrixWorld)
  if (!geom.getAttribute('normal')) geom.computeVertexNormals()
  geom.computeBoundingSphere()

  const posAttr = geom.getAttribute('position') as THREE.BufferAttribute
  const normAttr = geom.getAttribute('normal') as THREE.BufferAttribute | undefined
  const rawBlender = (geom.getAttribute(STUDIO_BLENDER_VERTEX_INDEX_ATTR.toLowerCase())
    ?? geom.getAttribute(STUDIO_BLENDER_VERTEX_INDEX_ATTR)) as THREE.BufferAttribute | undefined

  const count = posAttr.count
  const positions = new Float32Array(count * 3)
  for (let i = 0; i < count; i++) {
    positions[i * 3] = posAttr.getX(i)
    positions[i * 3 + 1] = posAttr.getY(i)
    positions[i * 3 + 2] = posAttr.getZ(i)
  }
  let normals: Float32Array | null = null
  if (normAttr && normAttr.count === count) {
    normals = new Float32Array(count * 3)
    for (let i = 0; i < count; i++) {
      normals[i * 3] = normAttr.getX(i)
      normals[i * 3 + 1] = normAttr.getY(i)
      normals[i * 3 + 2] = normAttr.getZ(i)
    }
  }
  const blenderIndices = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    blenderIndices[i] = rawBlender ? rawBlender.getX(i) : i
  }

  const sphere = geom.boundingSphere ?? new THREE.Sphere(new THREE.Vector3(), 0.5)
  const rawName = (mesh.name || mesh.parent?.name || 'WearableMesh').trim()
  const objectName = rawName.replace(/[^A-Za-z0-9._ -]+/g, '_').slice(0, 80) || 'WearableMesh'

  return {
    objectName,
    geometry: geom,
    positions,
    normals,
    blenderIndices,
    center: sphere.center.clone(),
    radius: Math.max(sphere.radius, 0.1),
  }
}

function ClayScene({
  mesh,
  tool,
  mode,
  brushRadius,
  wireframe,
  disabled,
  selectedBlender,
  onSelectHits,
  projectRef,
}: {
  mesh: LoadedClayMesh
  tool: VertexSelectionTool
  mode: VertexSelectionMode
  brushRadius: number
  wireframe: boolean
  disabled: boolean
  selectedBlender: ReadonlySet<number>
  onSelectHits: (browserIndices: number[], overrideMode?: VertexSelectionMode) => void
  projectRef: React.MutableRefObject<(() => ProjectedVertex[]) | null>
}) {
  const { camera, size } = useThree()
  const paintingRef = useRef(false)

  // Frame camera to bounding sphere whenever mesh changes
  useEffect(() => {
    const dist = Math.max(mesh.radius * 2.6, 0.45)
    camera.position.set(mesh.center.x, mesh.center.y + mesh.radius * 0.25, mesh.center.z + dist)
    camera.near = Math.max(mesh.radius * 0.01, 0.005)
    camera.far = Math.max(mesh.radius * 50, 50)
    camera.lookAt(mesh.center)
    camera.updateProjectionMatrix()
  }, [camera, mesh])

  // Expose projection callback for 2D marquee box select
  useEffect(() => {
    projectRef.current = () => {
      const count = mesh.positions.length / 3
      const out: ProjectedVertex[] = new Array(count)
      const v = new THREE.Vector3()
      for (let i = 0; i < count; i++) {
        v.set(mesh.positions[i * 3], mesh.positions[i * 3 + 1], mesh.positions[i * 3 + 2])
        v.project(camera)
        const visible = v.z >= -1 && v.z <= 1
        out[i] = {
          x: ((v.x + 1) / 2) * size.width,
          y: ((1 - v.y) / 2) * size.height,
          visible,
        }
      }
      return out
    }
    return () => { projectRef.current = null }
  }, [camera, mesh, projectRef, size.height, size.width])

  useEffect(() => {
    const stop = () => { paintingRef.current = false }
    window.addEventListener('pointerup', stop)
    return () => window.removeEventListener('pointerup', stop)
  }, [])

  // Expand canonical Blender selection back to all seam/split-normal browser vertices for highlighting
  const highlightGeometry = useMemo(() => {
    const g = new THREE.BufferGeometry()
    const expanded = expandBlenderVerticesToBrowser(selectedBlender, mesh.blenderIndices)
    const pts = new Float32Array(expanded.length * 3)
    for (let i = 0; i < expanded.length; i++) {
      const idx = expanded[i]
      pts[i * 3] = mesh.positions[idx * 3]
      pts[i * 3 + 1] = mesh.positions[idx * 3 + 1]
      pts[i * 3 + 2] = mesh.positions[idx * 3 + 2]
    }
    g.setAttribute('position', new THREE.BufferAttribute(pts, 3))
    return g
  }, [mesh.blenderIndices, mesh.positions, selectedBlender])

  useEffect(() => () => highlightGeometry.dispose(), [highlightGeometry])

  const applyHit = useCallback((point: THREE.Vector3, effectiveTool: VertexSelectionTool) => {
    if (disabled) return
    const p: [number, number, number] = [point.x, point.y, point.z]
    if (effectiveTool === 'click') {
      const nearest = findNearestVertex(mesh.positions, p)
      if (nearest >= 0) onSelectHits([nearest], mode)
    } else if (effectiveTool === 'brush') {
      const hits = selectVerticesInBrush(mesh.positions, p, brushRadius)
      if (hits.length > 0) onSelectHits(hits, mode)
    }
  }, [brushRadius, disabled, mesh.positions, mode, onSelectHits])

  const onPointerDown = (e: ThreeEvent<PointerEvent>) => {
    if (disabled || tool === 'orbit' || tool === 'box' || e.button !== 0) return
    e.stopPropagation()
    if (tool === 'brush') paintingRef.current = true
    applyHit(e.point, tool)
  }

  const onPointerMove = (e: ThreeEvent<PointerEvent>) => {
    if (disabled || tool !== 'brush' || !paintingRef.current) return
    e.stopPropagation()
    applyHit(e.point, 'brush')
  }

  const pointSize = Math.max(mesh.radius * 0.04, 0.008)

  return (
    <>
      <ambientLight intensity={0.65} />
      <directionalLight position={[2, 3, 2]} intensity={1.1} />
      <directionalLight position={[-2, -1, -2]} intensity={0.45} />
      <mesh
        geometry={mesh.geometry}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
      >
        <meshStandardMaterial color="#c9cdd4" roughness={0.78} metalness={0.05} side={THREE.DoubleSide} />
      </mesh>
      {wireframe && (
        <mesh geometry={mesh.geometry}>
          <meshBasicMaterial color="#4b5563" wireframe transparent opacity={0.35} />
        </mesh>
      )}
      {selectedBlender.size > 0 && (
        <points geometry={highlightGeometry}>
          <pointsMaterial color="#22d3ee" size={pointSize} sizeAttenuation depthTest={false} />
        </points>
      )}
      <OrbitControls
        makeDefault
        target={[mesh.center.x, mesh.center.y, mesh.center.z]}
        enableRotate={tool === 'orbit'}
        enablePan={tool === 'orbit'}
        enableZoom
      />
    </>
  )
}

export default function VertexSelectorStage({
  meshUrl,
  category,
  bodyShape,
  revision,
  disabled = false,
  initialSelection = null,
  onAttachSelection,
  onRefreshMesh,
  onClose,
}: Props) {
  const { t } = useI18n()
  const [mesh, setMesh] = useState<LoadedClayMesh | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [tool, setTool] = useState<VertexSelectionTool>('brush')
  const [mode, setMode] = useState<VertexSelectionMode>('add')
  const [wireframe, setWireframe] = useState(true)
  const [brushRadius, setBrushRadius] = useState(0.06)
  const [selectedBlender, setSelectedBlender] = useState<Set<number>>(() =>
    initialSelection && initialSelection.category === category && initialSelection.bodyShape === bodyShape
      ? new Set(initialSelection.blenderIndices)
      : new Set(),
  )
  const [marquee, setMarquee] = useState<ScreenBox | null>(null)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const projectRef = useRef<(() => ProjectedVertex[]) | null>(null)

  useEffect(() => {
    let cancelled = false
    let loadedGeom: THREE.BufferGeometry | null = null
    setLoading(true)
    setLoadError(false)
    const controller = new AbortController()

    fetch(meshUrl, { credentials: 'omit', signal: controller.signal })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        return res.arrayBuffer()
      })
      .then((buf) => new Promise<THREE.Object3D>((resolve, reject) => {
        const loader = new GLTFLoader()
        loader.parse(buf, '', (gltf) => resolve(gltf.scene), reject)
      }))
      .then((scene) => {
        if (cancelled) return
        const extracted = extractClayMesh(scene)
        if (!extracted) {
          setLoadError(true)
          setMesh(null)
        } else {
          loadedGeom = extracted.geometry
          setMesh(extracted)
        }
        setLoading(false)
      })
      .catch(() => {
        if (cancelled) return
        setLoadError(true)
        setMesh(null)
        setLoading(false)
      })

    return () => {
      cancelled = true
      controller.abort()
      loadedGeom?.dispose()
    }
  }, [meshUrl])

  const onSelectHits = useCallback((browserIndices: number[], overrideMode?: VertexSelectionMode) => {
    if (!mesh || disabled) return
    setSelectedBlender((prev) => applyVertexSelection(prev, browserIndices, mesh.blenderIndices, overrideMode ?? mode))
  }, [disabled, mesh, mode])

  // Marquee box select overlay pointer handlers
  const onBoxPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (disabled || tool !== 'box' || e.button !== 0 || !containerRef.current) return
    const rect = containerRef.current.getBoundingClientRect()
    const x = e.clientX - rect.left
    const y = e.clientY - rect.top
    e.currentTarget.setPointerCapture(e.pointerId)
    setMarquee({ x0: x, y0: y, x1: x, y1: y })
  }

  const onBoxPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!marquee || !containerRef.current) return
    const rect = containerRef.current.getBoundingClientRect()
    setMarquee((prev) => (prev ? { ...prev, x1: e.clientX - rect.left, y1: e.clientY - rect.top } : null))
  }

  const onBoxPointerUp = () => {
    if (!marquee) return
    const box = marquee
    setMarquee(null)
    if (!projectRef.current) return
    const hits = selectVerticesInBox(projectRef.current(), box)
    if (hits.length > 0) onSelectHits(hits, mode)
  }

  const handleAttach = () => {
    if (!mesh || selectedBlender.size === 0 || disabled) return
    const built = buildPromptSelection({
      category,
      bodyShape,
      revision,
      object: mesh.objectName,
      selectedBlenderIndices: selectedBlender,
      positions: mesh.positions,
      normals: mesh.normals ?? undefined,
      blenderIndexAttr: mesh.blenderIndices,
    })
    if (built) onAttachSelection(built)
  }

  const tools: Array<[VertexSelectionTool, string]> = [
    ['orbit', t('studioWs.vertexToolOrbit')],
    ['click', t('studioWs.vertexToolClick')],
    ['brush', t('studioWs.vertexToolBrush')],
    ['box', t('studioWs.vertexToolBox')],
  ]

  return (
    <div aria-label={t('studioWs.vertexSelectAria')} className="flex flex-col">
      <div ref={containerRef} className="relative mx-auto aspect-square w-full max-w-[560px] select-none bg-gray-950">
        {loading ? (
          <p className="absolute inset-0 flex items-center justify-center px-6 text-center text-sm text-gray-400" aria-live="polite">
            {t('studioWs.vertexLoadingMesh')}
          </p>
        ) : loadError || !mesh ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center text-sm text-gray-400">
            <p>{t('studioWs.vertexLoadFailed')}</p>
            <button type="button" onClick={() => onRefreshMesh()} className="text-blue-300 underline">
              {t('studioWs.vertexRefreshMesh')}
            </button>
          </div>
        ) : (
          <>
            <Canvas dpr={[1, 2]} camera={{ fov: 40 }} gl={{ antialias: true }}>
              <ClayScene
                mesh={mesh}
                tool={tool}
                mode={mode}
                brushRadius={brushRadius}
                wireframe={wireframe}
                disabled={disabled}
                selectedBlender={selectedBlender}
                onSelectHits={onSelectHits}
                projectRef={projectRef}
              />
            </Canvas>
            {tool === 'box' && !disabled && (
              <div
                className="absolute inset-0 cursor-crosshair"
                onPointerDown={onBoxPointerDown}
                onPointerMove={onBoxPointerMove}
                onPointerUp={onBoxPointerUp}
              >
                {marquee && (
                  <div
                    className="pointer-events-none absolute border border-cyan-400 bg-cyan-400/15"
                    style={{
                      left: Math.min(marquee.x0, marquee.x1),
                      top: Math.min(marquee.y0, marquee.y1),
                      width: Math.abs(marquee.x1 - marquee.x0),
                      height: Math.abs(marquee.y1 - marquee.y0),
                    }}
                  />
                )}
              </div>
            )}
          </>
        )}
      </div>

      <div className="space-y-2.5 border-t border-gray-800 p-3">
        {disabled && (
          <p className="text-xs text-amber-300" role="status">{t('studioWs.vertexLockedBusy')}</p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1" role="group" aria-label={t('studioWs.vertexSelectAria')}>
            {tools.map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={tool === id}
                disabled={disabled}
                onClick={() => setTool(id)}
                className={`rounded px-2.5 py-1 text-xs font-medium disabled:opacity-40 ${tool === id ? 'bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-500/50' : 'text-gray-400 hover:text-white'}`}
              >
                {label}
              </button>
            ))}
            <span className="mx-1 h-4 w-px bg-gray-800" aria-hidden="true" />
            {(['add', 'remove'] as const).map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={mode === m}
                disabled={disabled || tool === 'orbit'}
                onClick={() => setMode(m)}
                className={`rounded px-2 py-1 text-xs disabled:opacity-40 ${mode === m ? 'bg-white/[0.1] text-white' : 'text-gray-400 hover:text-white'}`}
              >
                {m === 'add' ? t('studioWs.vertexModeAdd') : t('studioWs.vertexModeRemove')}
              </button>
            ))}
            <button
              type="button"
              aria-pressed={wireframe}
              onClick={() => setWireframe((v) => !v)}
              className={`rounded px-2 py-1 text-xs ${wireframe ? 'bg-white/[0.1] text-white' : 'text-gray-400 hover:text-white'}`}
            >
              {t('studioWs.vertexWireframe')}
            </button>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-gray-800 bg-gray-950 px-2.5 py-1 text-xs text-gray-300 hover:border-gray-700 hover:text-white"
          >
            {t('studioWs.exitVertexSelect')}
          </button>
        </div>

        {tool === 'brush' && (
          <div className="flex items-center gap-3 text-xs text-gray-400">
            <label htmlFor="vertex-brush-radius" className="shrink-0">{t('studioWs.vertexBrushRadius')}</label>
            <input
              id="vertex-brush-radius"
              type="range"
              min={0.02}
              max={0.25}
              step={0.01}
              disabled={disabled}
              value={brushRadius}
              onChange={(e) => setBrushRadius(Number(e.target.value))}
              className="h-1.5 flex-1 accent-cyan-400"
            />
            <span className="w-12 text-right font-mono text-gray-300">{Math.round(brushRadius * 100)} cm</span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-gray-400">
            {selectedBlender.size > 0
              ? t('studioWs.vertexCount', { count: selectedBlender.size })
              : t('studioWs.vertexNoneSelected')}
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={disabled || selectedBlender.size === 0}
              onClick={() => setSelectedBlender(new Set())}
              className="rounded-md border border-gray-800 px-2.5 py-1 text-xs text-gray-300 hover:border-gray-700 hover:text-white disabled:opacity-40"
            >
              {t('studioWs.vertexClear')}
            </button>
            <button
              type="button"
              disabled={disabled || selectedBlender.size === 0 || !mesh}
              onClick={handleAttach}
              className="rounded-md bg-cyan-500 px-3 py-1 text-xs font-medium text-gray-950 hover:bg-cyan-400 disabled:opacity-40"
            >
              {t('studioWs.vertexAttach')}
            </button>
          </div>
        </div>
        <p className="text-[11px] text-gray-500">{t('studioWs.vertexClayNotice')}</p>
      </div>
    </div>
  )
}
