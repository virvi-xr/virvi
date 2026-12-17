'use client'

import type * as ThreeTypes from 'three'
import { computeModelFraming } from './asset-preview'

export interface GlbPreviewResult {
  thumbnailData: string // base64 without data: prefix
  thumbnailContentType: string
  triangleCount: number
  materialCount: number
  textureCount: number
  dimensions: { width: number; height: number; depth: number }
}

export interface GlbPreviewOptions {
  /** Y-axis rotation applied to the model before framing, in degrees (default 180° to match Decentraland's front). */
  yawDeg?: number
}

/** Default Y rotation (180°) so Decentraland-oriented GLBs face the preview camera from the front. */
export const DEFAULT_THUMBNAIL_YAW_DEG = 180

export function normalizePreviewYawDeg(deg: number | undefined): number {
  if (typeof deg !== 'number' || !Number.isFinite(deg)) return DEFAULT_THUMBNAIL_YAW_DEG
  const wrapped = ((Math.round(deg) % 360) + 360) % 360
  return wrapped
}

interface SharedRendererContext {
  THREE: typeof ThreeTypes
  renderer: ThreeTypes.WebGLRenderer
  envMap: ThreeTypes.Texture | null
  loader: import('three/examples/jsm/loaders/GLTFLoader.js').GLTFLoader
}

const PREVIEW_SIZE = 512
let sharedCtxPromise: Promise<SharedRendererContext | null> | null = null
let renderChain: Promise<unknown> = Promise.resolve()

async function getSharedContext(): Promise<SharedRendererContext | null> {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null
  if (sharedCtxPromise) return sharedCtxPromise

  sharedCtxPromise = (async () => {
    try {
      const [THREE, { GLTFLoader }, { RoomEnvironment }] = await Promise.all([
        import('three'),
        import('three/examples/jsm/loaders/GLTFLoader.js'),
        import('three/examples/jsm/environments/RoomEnvironment.js'),
      ])

      const canvas = document.createElement('canvas')
      canvas.width = PREVIEW_SIZE
      canvas.height = PREVIEW_SIZE

      const renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: true,
        alpha: false,
        preserveDrawingBuffer: true,
        powerPreference: 'default',
      })
      renderer.setSize(PREVIEW_SIZE, PREVIEW_SIZE, false)
      renderer.setPixelRatio(1)
      renderer.outputColorSpace = THREE.SRGBColorSpace
      renderer.toneMapping = THREE.ACESFilmicToneMapping
      renderer.toneMappingExposure = 1.05

      let envMap: ThreeTypes.Texture | null = null
      try {
        const pmrem = new THREE.PMREMGenerator(renderer)
        const roomEnv = new RoomEnvironment()
        envMap = pmrem.fromScene(roomEnv, 0.04).texture
        roomEnv.dispose()
        pmrem.dispose()
      } catch {
        envMap = null
      }

      const loader = new GLTFLoader()
      return { THREE, renderer, envMap, loader }
    } catch {
      sharedCtxPromise = null
      return null
    }
  })()

  return sharedCtxPromise
}

function disposeObject(root: ThreeTypes.Object3D): void {
  const geometries = new Set<ThreeTypes.BufferGeometry>()
  const materials = new Set<ThreeTypes.Material>()
  const textures = new Set<ThreeTypes.Texture>()

  root.traverse((node: any) => {
    if (node.geometry) geometries.add(node.geometry)
    const mats = Array.isArray(node.material) ? node.material : node.material ? [node.material] : []
    for (const mat of mats) {
      materials.add(mat)
      for (const value of Object.values(mat)) {
        if (value && typeof value === 'object' && (value as any).isTexture) {
          textures.add(value as ThreeTypes.Texture)
        }
      }
    }
  })

  for (const tex of textures) tex.dispose()
  for (const mat of materials) mat.dispose()
  for (const geo of geometries) geo.dispose()
}

function extractModelStats(THREE: typeof ThreeTypes, root: ThreeTypes.Object3D, box: ThreeTypes.Box3) {
  let triangleCount = 0
  const materials = new Set<unknown>()
  const textures = new Set<unknown>()

  root.traverse((node: any) => {
    if (node.isMesh && node.geometry) {
      const geo = node.geometry as ThreeTypes.BufferGeometry
      if (geo.index) {
        triangleCount += Math.floor(geo.index.count / 3)
      } else if (geo.attributes?.position) {
        triangleCount += Math.floor(geo.attributes.position.count / 3)
      }
    }
    const mats = Array.isArray(node.material) ? node.material : node.material ? [node.material] : []
    for (const mat of mats) {
      materials.add(mat)
      for (const value of Object.values(mat)) {
        if (value && typeof value === 'object' && (value as any).isTexture) {
          textures.add(value)
        }
      }
    }
  })

  const size = new THREE.Vector3()
  if (!box.isEmpty()) box.getSize(size)
  const round2 = (n: number) => Math.round(n * 100) / 100

  return {
    triangleCount,
    materialCount: materials.size,
    textureCount: textures.size,
    dimensions: {
      width: round2(size.x),
      height: round2(size.y),
      depth: round2(size.z),
    },
  }
}

async function renderOnce(arrayBuffer: ArrayBuffer, options?: GlbPreviewOptions): Promise<GlbPreviewResult | null> {
  const ctx = await getSharedContext()
  if (!ctx) return null

  const { THREE, renderer, envMap, loader } = ctx
  const gltf = await new Promise<any>((resolve, reject) => {
    loader.parse(arrayBuffer, '', resolve, reject)
  })

  const root: ThreeTypes.Object3D = gltf.scene || gltf.scenes?.[0]
  if (!root) return null

  root.traverse((child: any) => {
    if (typeof child.name === 'string' && child.name.toLowerCase().includes('_collider')) {
      child.visible = false
    }
  })

  // Rotate around Y before measuring/framing so Decentraland-oriented GLBs face the camera & key light cleanly.
  const yawDeg = normalizePreviewYawDeg(options?.yawDeg)
  root.rotation.y = (yawDeg * Math.PI) / 180

  const scene = new THREE.Scene()
  scene.background = new THREE.Color(0x182030)
  if (envMap) scene.environment = envMap

  const hemi = new THREE.HemisphereLight(0xffffff, 0x334155, 1.1)
  scene.add(hemi)

  const keyLight = new THREE.DirectionalLight(0xfff7ed, 1.8)
  keyLight.position.set(4, 6, 5)
  scene.add(keyLight)

  const fillLight = new THREE.DirectionalLight(0x93c5fd, 0.7)
  fillLight.position.set(-5, 3, -3)
  scene.add(fillLight)

  scene.add(root)
  root.updateMatrixWorld(true)

  const box = new THREE.Box3()
  root.traverse((child: any) => {
    if (child.isMesh && child.visible) box.expandByObject(child)
  })
  if (box.isEmpty()) box.setFromObject(root)
  const stats = extractModelStats(THREE, root, box)
  const framing = box.isEmpty()
    ? computeModelFraming({ min: [-1, 0, -1], max: [1, 1, 1] }, 36)
    : computeModelFraming(
        {
          min: [box.min.x, box.min.y, box.min.z],
          max: [box.max.x, box.max.y, box.max.z],
        },
        36,
      )

  root.position.set(framing.offset[0], framing.offset[1], framing.offset[2])
  root.updateMatrixWorld(true)

  const camera = new THREE.PerspectiveCamera(
    36,
    1,
    Math.max(framing.radius / 200, 0.001),
    framing.far,
  )
  camera.position.set(framing.cameraPosition[0], framing.cameraPosition[1], framing.cameraPosition[2])
  camera.lookAt(framing.target[0], framing.target[1], framing.target[2])
  camera.updateProjectionMatrix()

  renderer.render(scene, camera)

  let dataUrl = renderer.domElement.toDataURL('image/webp', 0.88)
  if (!dataUrl.startsWith('data:image/webp')) {
    dataUrl = renderer.domElement.toDataURL('image/png')
  }

  scene.remove(root)
  disposeObject(root)

  const comma = dataUrl.indexOf(',')
  if (comma < 0) return null
  const header = dataUrl.slice(5, comma)
  const contentType = header.split(';')[0] || 'image/png'
  const thumbnailData = dataUrl.slice(comma + 1)

  return {
    thumbnailData,
    thumbnailContentType: contentType,
    ...stats,
  }
}

/**
 * Renders a 512x512 WebP preview image + model stats from a GLB/GLTF ArrayBuffer using a shared WebGL context.
 * Defaults to 180° Y-rotation so Decentraland-oriented GLBs face the camera; pass `options.yawDeg` to override.
 * Returns null if WebGL is unavailable or the file cannot be parsed (non-fatal).
 */
export function renderGlbPreviewFromArrayBuffer(
  buffer: ArrayBuffer,
  options?: GlbPreviewOptions,
): Promise<GlbPreviewResult | null> {
  const run = async (): Promise<GlbPreviewResult | null> => {
    try {
      return await renderOnce(buffer, options)
    } catch {
      return null
    }
  }
  const next = renderChain.then(run, run)
  renderChain = next.then(
    () => undefined,
    () => undefined,
  )
  return next
}

/**
 * Renders a 512x512 WebP preview image + model stats from a browser File (.glb or .gltf).
 */
export async function renderGlbPreviewFromFile(
  file: File,
  options?: GlbPreviewOptions,
): Promise<GlbPreviewResult | null> {
  if (!/\.(glb|gltf)$/i.test(file.name) && file.type !== 'model/gltf-binary' && file.type !== 'model/gltf+json') {
    return null
  }
  try {
    const buffer = await file.arrayBuffer()
    return await renderGlbPreviewFromArrayBuffer(buffer, options)
  } catch {
    return null
  }
}
