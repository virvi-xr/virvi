import { STUDIO_BLENDER_VERTEX_INDEX_ATTR, STUDIO_SELECTION_OBJECT_RE } from '@virvixr/shared'

/**
 * Pure-TypeScript glTF 2.0 binary (.glb) stripper for Design Studio hybrid editor clay previews (LIV-179).
 *
 * Produces a lightweight, untextured clay GLB suitable for browser vertex selection:
 * - Strips ALL images, textures, samplers, materials, UVs (TEXCOORD_*), vertex colors (COLOR_*),
 *   tangents, skinning attributes (JOINTS_*, WEIGHTS_*), skins, animations, cameras, extensions, and extras.
 * - Quantizes vertex positions to 0.1 mm (1e-4 m) so raw unpaid precision is reduced while selection stays crisp.
 * - Preserves an existing `_BLENDER_VERTEX_INDEX` per-vertex attribute if stamped by Blender, OR welds
 *   spatially identical vertices across UV seams and hard normals to synthesize a deterministic
 *   `_BLENDER_VERTEX_INDEX` (FLOAT SCALAR, bit-exact for integers up to 2^24 = 16,777,216).
 * - Preserves sanitized node/mesh names so browser selections identify the Blender object cleanly.
 */

const GLB_MAGIC = 0x46546c67 // 'glTF'
const GLB_VERSION = 2
const CHUNK_JSON = 0x4e4f534a // 'JSON'
const CHUNK_BIN = 0x004e4942 // 'BIN\0'
const MAX_GLB_BYTES = 64 * 1024 * 1024

// glTF 2.0 component types
const COMP_BYTE = 5120
const COMP_UBYTE = 5121
const COMP_SHORT = 5122
const COMP_USHORT = 5123
const COMP_UINT = 5125
const COMP_FLOAT = 5126

const TYPE_COMPONENTS: Record<string, number> = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
  MAT2: 4,
  MAT3: 9,
  MAT4: 16,
}

const COMP_BYTES: Record<number, number> = {
  [COMP_BYTE]: 1,
  [COMP_UBYTE]: 1,
  [COMP_SHORT]: 2,
  [COMP_USHORT]: 2,
  [COMP_UINT]: 4,
  [COMP_FLOAT]: 4,
}

export class PreviewMeshError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PreviewMeshError'
  }
}

type GltfAccessor = {
  bufferView?: number
  byteOffset?: number
  componentType: number
  count: number
  type: string
  normalized?: boolean
  min?: number[]
  max?: number[]
}

type GltfBufferView = {
  buffer: number
  byteOffset?: number
  byteLength: number
  byteStride?: number
  target?: number
}

type GltfPrimitive = {
  attributes?: Record<string, number>
  indices?: number
  mode?: number
}

type GltfMesh = {
  name?: string
  primitives?: GltfPrimitive[]
}

type GltfNode = {
  name?: string
  mesh?: number
  children?: number[]
  translation?: number[]
  rotation?: number[]
  scale?: number[]
  matrix?: number[]
}

type GltfJson = {
  asset?: { version?: string }
  scene?: number
  scenes?: Array<{ name?: string; nodes?: number[] }>
  nodes?: GltfNode[]
  meshes?: GltfMesh[]
  accessors?: GltfAccessor[]
  bufferViews?: GltfBufferView[]
  buffers?: Array<{ byteLength: number }>
}

function readComponent(buf: Buffer, offset: number, compType: number): number {
  switch (compType) {
    case COMP_BYTE: return buf.readInt8(offset)
    case COMP_UBYTE: return buf.readUInt8(offset)
    case COMP_SHORT: return buf.readInt16LE(offset)
    case COMP_USHORT: return buf.readUInt16LE(offset)
    case COMP_UINT: return buf.readUInt32LE(offset)
    case COMP_FLOAT: return buf.readFloatLE(offset)
    default: throw new PreviewMeshError(`Unsupported glTF componentType ${compType}`)
  }
}

function readAccessorValues(gltf: GltfJson, bin: Buffer, accessorIndex: number): Float64Array {
  const acc = gltf.accessors?.[accessorIndex]
  if (!acc) throw new PreviewMeshError(`Missing glTF accessor ${accessorIndex}`)
  const comps = TYPE_COMPONENTS[acc.type]
  const compSize = COMP_BYTES[acc.componentType]
  if (!comps || !compSize) throw new PreviewMeshError(`Unsupported accessor type ${acc.type}/${acc.componentType}`)
  if (!Number.isInteger(acc.count) || acc.count < 0 || acc.count > 2_000_000) {
    throw new PreviewMeshError(`Invalid accessor count ${acc.count}`)
  }
  const out = new Float64Array(acc.count * comps)
  if (acc.bufferView === undefined) return out // zero-initialized per glTF spec
  const view = gltf.bufferViews?.[acc.bufferView]
  if (!view) throw new PreviewMeshError(`Missing glTF bufferView ${acc.bufferView}`)
  const elemBytes = comps * compSize
  const stride = view.byteStride && view.byteStride > 0 ? view.byteStride : elemBytes
  if (stride < elemBytes) throw new PreviewMeshError('Invalid glTF bufferView stride')
  const base = (view.byteOffset ?? 0) + (acc.byteOffset ?? 0)
  const end = acc.count === 0 ? base : base + (acc.count - 1) * stride + elemBytes
  if (base < 0 || end > bin.length) throw new PreviewMeshError('glTF accessor exceeds BIN chunk bounds')

  for (let i = 0; i < acc.count; i++) {
    const rowOff = base + i * stride
    for (let c = 0; c < comps; c++) {
      out[i * comps + c] = readComponent(bin, rowOff + c * compSize, acc.componentType)
    }
  }
  return out
}

function sanitizeObjectName(raw: unknown, fallback: string): string {
  if (typeof raw === 'string') {
    const cleaned = raw.trim().replace(/[^A-Za-z0-9._ -]+/g, '_').slice(0, 80)
    if (cleaned && STUDIO_SELECTION_OBJECT_RE.test(cleaned)) return cleaned
  }
  return fallback
}

function pad4(buf: Buffer, padByte: number): Buffer {
  const rem = buf.length % 4
  if (rem === 0) return buf
  return Buffer.concat([buf, Buffer.alloc(4 - rem, padByte)])
}

/**
 * Strips a wearable GLB into an untextured clay preview GLB with quantized positions
 * and a per-vertex `_BLENDER_VERTEX_INDEX` attribute (FLOAT SCALAR).
 */
export function stripGlbToClayPreview(glb: Buffer): Buffer {
  if (!Buffer.isBuffer(glb) || glb.length < 20 || glb.length > MAX_GLB_BYTES) {
    throw new PreviewMeshError('Invalid GLB size')
  }
  if (glb.readUInt32LE(0) !== GLB_MAGIC || glb.readUInt32LE(4) !== GLB_VERSION) {
    throw new PreviewMeshError('Not a glTF 2.0 binary (.glb)')
  }
  const declaredLen = glb.readUInt32LE(8)
  if (declaredLen < 20 || declaredLen > glb.length) {
    throw new PreviewMeshError('Truncated GLB header')
  }

  let offset = 12
  let jsonChunk: Buffer | null = null
  let binChunk: Buffer = Buffer.alloc(0)
  while (offset + 8 <= declaredLen) {
    const chunkLen = glb.readUInt32LE(offset)
    const chunkType = glb.readUInt32LE(offset + 4)
    offset += 8
    if (offset + chunkLen > declaredLen) throw new PreviewMeshError('Truncated GLB chunk')
    const data = glb.subarray(offset, offset + chunkLen)
    if (chunkType === CHUNK_JSON && !jsonChunk) jsonChunk = data
    else if (chunkType === CHUNK_BIN && binChunk.length === 0) binChunk = data
    offset += chunkLen
  }
  if (!jsonChunk) throw new PreviewMeshError('GLB missing JSON chunk')

  let src: GltfJson
  try {
    src = JSON.parse(jsonChunk.toString('utf8')) as GltfJson
  } catch {
    throw new PreviewMeshError('GLB JSON chunk is not valid JSON')
  }

  const binParts: Buffer[] = []
  let binCursor = 0
  const outViews: GltfBufferView[] = []
  const outAccessors: GltfAccessor[] = []

  const appendBuffer = (bytes: Buffer, target?: number): number => {
    const padded = pad4(bytes, 0)
    const viewIndex = outViews.length
    outViews.push({
      buffer: 0,
      byteOffset: binCursor,
      byteLength: bytes.length,
      ...(target ? { target } : {}),
    })
    binParts.push(padded)
    binCursor += padded.length
    return viewIndex
  }

  const outMeshes: GltfMesh[] = []
  const srcMeshes = Array.isArray(src.meshes) ? src.meshes : []
  if (srcMeshes.length === 0) throw new PreviewMeshError('GLB has no meshes')

  for (let mIdx = 0; mIdx < srcMeshes.length; mIdx++) {
    const m = srcMeshes[mIdx]
    const outPrims: GltfPrimitive[] = []
    for (const prim of m.primitives ?? []) {
      const attrs = prim.attributes ?? {}
      if (typeof attrs.POSITION !== 'number') continue

      const rawPos = readAccessorValues(src, binChunk, attrs.POSITION)
      const vertexCount = Math.floor(rawPos.length / 3)
      if (vertexCount <= 0) continue

      // Quantize positions to 0.1 mm and compute min/max
      const posBuf = Buffer.allocUnsafe(vertexCount * 12)
      let minX = Infinity, minY = Infinity, minZ = Infinity
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
      const quantizedKeys: string[] = new Array(vertexCount)
      for (let i = 0; i < vertexCount; i++) {
        const qx = Math.round(rawPos[i * 3] * 10_000) / 10_000
        const qy = Math.round(rawPos[i * 3 + 1] * 10_000) / 10_000
        const qz = Math.round(rawPos[i * 3 + 2] * 10_000) / 10_000
        posBuf.writeFloatLE(qx, i * 12)
        posBuf.writeFloatLE(qy, i * 12 + 4)
        posBuf.writeFloatLE(qz, i * 12 + 8)
        if (qx < minX) minX = qx
        if (qy < minY) minY = qy
        if (qz < minZ) minZ = qz
        if (qx > maxX) maxX = qx
        if (qy > maxY) maxY = qy
        if (qz > maxZ) maxZ = qz
        quantizedKeys[i] = `${Math.round(qx * 10_000)},${Math.round(qy * 10_000)},${Math.round(qz * 10_000)}`
      }
      const posView = appendBuffer(posBuf, 34962) // ARRAY_BUFFER
      const posAcc = outAccessors.length
      outAccessors.push({
        bufferView: posView,
        componentType: COMP_FLOAT,
        count: vertexCount,
        type: 'VEC3',
        min: [minX, minY, minZ],
        max: [maxX, maxY, maxZ],
      })

      const outAttrs: Record<string, number> = { POSITION: posAcc }

      // Preserve NORMAL if present
      if (typeof attrs.NORMAL === 'number') {
        const rawNorm = readAccessorValues(src, binChunk, attrs.NORMAL)
        if (Math.floor(rawNorm.length / 3) === vertexCount) {
          const normBuf = Buffer.allocUnsafe(vertexCount * 12)
          for (let i = 0; i < vertexCount; i++) {
            const nx = rawNorm[i * 3]
            const ny = rawNorm[i * 3 + 1]
            const nz = rawNorm[i * 3 + 2]
            const len = Math.hypot(nx, ny, nz) || 1
            normBuf.writeFloatLE(nx / len, i * 12)
            normBuf.writeFloatLE(ny / len, i * 12 + 4)
            normBuf.writeFloatLE(nz / len, i * 12 + 8)
          }
          const normView = appendBuffer(normBuf, 34962)
          const normAcc = outAccessors.length
          outAccessors.push({
            bufferView: normView,
            componentType: COMP_FLOAT,
            count: vertexCount,
            type: 'VEC3',
          })
          outAttrs.NORMAL = normAcc
        }
      }

      // Preserve Blender-stamped _BLENDER_VERTEX_INDEX, or weld spatially identical vertices across seams/hard edges
      const bIdxBuf = Buffer.allocUnsafe(vertexCount * 4)
      let minIdx = Infinity
      let maxIdx = -Infinity
      const existingAttr = attrs[STUDIO_BLENDER_VERTEX_INDEX_ATTR] ?? attrs[STUDIO_BLENDER_VERTEX_INDEX_ATTR.toLowerCase()]
      if (typeof existingAttr === 'number') {
        const rawIdx = readAccessorValues(src, binChunk, existingAttr)
        for (let i = 0; i < vertexCount; i++) {
          const v = i < rawIdx.length && Number.isFinite(rawIdx[i]) ? Math.max(0, Math.round(rawIdx[i])) : i
          bIdxBuf.writeFloatLE(v, i * 4)
          if (v < minIdx) minIdx = v
          if (v > maxIdx) maxIdx = v
        }
      } else {
        const welded = new Map<string, number>()
        let nextId = 0
        for (let i = 0; i < vertexCount; i++) {
          const key = quantizedKeys[i]
          let id = welded.get(key)
          if (id === undefined) {
            id = nextId++
            welded.set(key, id)
          }
          bIdxBuf.writeFloatLE(id, i * 4)
          if (id < minIdx) minIdx = id
          if (id > maxIdx) maxIdx = id
        }
      }
      const bIdxView = appendBuffer(bIdxBuf, 34962)
      const bIdxAcc = outAccessors.length
      outAccessors.push({
        bufferView: bIdxView,
        componentType: COMP_FLOAT,
        count: vertexCount,
        type: 'SCALAR',
        min: [minIdx],
        max: [maxIdx],
      })
      outAttrs[STUDIO_BLENDER_VERTEX_INDEX_ATTR] = bIdxAcc

      // Preserve triangle indices
      let outIndicesAcc: number | undefined
      if (typeof prim.indices === 'number') {
        const rawInd = readAccessorValues(src, binChunk, prim.indices)
        const useU32 = vertexCount > 65535
        const indBuf = Buffer.allocUnsafe(rawInd.length * (useU32 ? 4 : 2))
        for (let i = 0; i < rawInd.length; i++) {
          const v = Math.max(0, Math.min(vertexCount - 1, Math.round(rawInd[i])))
          if (useU32) indBuf.writeUInt32LE(v, i * 4)
          else indBuf.writeUInt16LE(v, i * 2)
        }
        const indView = appendBuffer(indBuf, 34963) // ELEMENT_ARRAY_BUFFER
        outIndicesAcc = outAccessors.length
        outAccessors.push({
          bufferView: indView,
          componentType: useU32 ? COMP_UINT : COMP_USHORT,
          count: rawInd.length,
          type: 'SCALAR',
        })
      }

      outPrims.push({
        attributes: outAttrs,
        ...(outIndicesAcc !== undefined ? { indices: outIndicesAcc } : {}),
        ...(typeof prim.mode === 'number' ? { mode: prim.mode } : {}),
      })
    }

    outMeshes.push({
      name: sanitizeObjectName(m.name, `Mesh_${mIdx}`),
      primitives: outPrims,
    })
  }

  if (!outMeshes.some((m) => (m.primitives?.length ?? 0) > 0)) {
    throw new PreviewMeshError('GLB contains no valid mesh primitives')
  }

  // Copy minimal node hierarchy (strip skins, cameras, weights, extensions, extras)
  const outNodes: GltfNode[] = (Array.isArray(src.nodes) ? src.nodes : []).map((n, i) => {
    const clean: GltfNode = { name: sanitizeObjectName(n.name, `Node_${i}`) }
    if (typeof n.mesh === 'number' && n.mesh >= 0 && n.mesh < outMeshes.length) clean.mesh = n.mesh
    if (Array.isArray(n.children)) {
      const kids = n.children.filter((c) => Number.isInteger(c) && c >= 0)
      if (kids.length) clean.children = kids
    }
    if (Array.isArray(n.translation) && n.translation.length === 3 && n.translation.every(Number.isFinite)) clean.translation = n.translation
    if (Array.isArray(n.rotation) && n.rotation.length === 4 && n.rotation.every(Number.isFinite)) clean.rotation = n.rotation
    if (Array.isArray(n.scale) && n.scale.length === 3 && n.scale.every(Number.isFinite)) clean.scale = n.scale
    if (Array.isArray(n.matrix) && n.matrix.length === 16 && n.matrix.every(Number.isFinite)) clean.matrix = n.matrix
    return clean
  })

  if (outNodes.length === 0) {
    outMeshes.forEach((m, i) => outNodes.push({ name: m.name, mesh: i }))
  }

  const outScenes = Array.isArray(src.scenes) && src.scenes.length > 0
    ? src.scenes.map((s, i) => ({
      name: sanitizeObjectName(s.name, `Scene_${i}`),
      nodes: Array.isArray(s.nodes) ? s.nodes.filter((n) => Number.isInteger(n) && n >= 0 && n < outNodes.length) : [],
    }))
    : [{ name: 'Scene', nodes: outNodes.map((_, i) => i) }]

  const outBin = Buffer.concat(binParts)
  const outJsonObj: GltfJson = {
    asset: { version: '2.0', generator: 'virvi-studio-clay-preview' } as GltfJson['asset'],
    scene: typeof src.scene === 'number' && src.scene >= 0 && src.scene < outScenes.length ? src.scene : 0,
    scenes: outScenes,
    nodes: outNodes,
    meshes: outMeshes,
    accessors: outAccessors,
    bufferViews: outViews,
    buffers: [{ byteLength: outBin.length }],
  }

  const jsonBytes = pad4(Buffer.from(JSON.stringify(outJsonObj), 'utf8'), 0x20)
  const binBytes = pad4(outBin, 0x00)
  const totalLength = 12 + 8 + jsonBytes.length + 8 + binBytes.length
  const header = Buffer.allocUnsafe(12)
  header.writeUInt32LE(GLB_MAGIC, 0)
  header.writeUInt32LE(GLB_VERSION, 4)
  header.writeUInt32LE(totalLength, 8)

  const jsonHdr = Buffer.allocUnsafe(8)
  jsonHdr.writeUInt32LE(jsonBytes.length, 0)
  jsonHdr.writeUInt32LE(CHUNK_JSON, 4)

  const binHdr = Buffer.allocUnsafe(8)
  binHdr.writeUInt32LE(binBytes.length, 0)
  binHdr.writeUInt32LE(CHUNK_BIN, 4)

  return Buffer.concat([header, jsonHdr, jsonBytes, binHdr, binBytes])
}
