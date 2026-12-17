/**
 * GLB v2 animation inspection and Decentraland compatibility sanitizer.
 *
 * 1. Extracts embedded `animations[].name` clip names so Virvi's Decentraland runtime can
 *    explicitly attach an `Animator` component with `{ playing: true, loop: true }`.
 * 2. Converts multi-target morph-weight (`path: "weights"`) animation samplers using
 *    `CUBICSPLINE` interpolation to `LINEAR` interpolation.
 *
 *    Why: Decentraland's `decentraland/unity-gltf` (`AnimationUtils.AddScalarCurve`) indexes
 *    `CUBICSPLINE` morph weights as `values[(key * targetCount + target) * 3 + 1]` instead of
 *    the glTF 2.0 layout `values[key * targetCount * 3 + targetCount + target]`. Whenever a
 *    mesh has more than 1 morph target, `CUBICSPLINE` reads the wrong floats/tangents and
 *    breaks vertex animations (such as animated water/fountains). Converting those samplers
 *    to `LINEAR` by extracting each keyframe's value block produces identical motion on baked
 *    clips and works reliably across Decentraland, Three.js, and Hyperfy.
 */

const GLB_MAGIC = 0x46546c67 // "glTF"
const GLB_VERSION = 2
const CHUNK_JSON = 0x4e4f534a // "JSON"
const CHUNK_BIN = 0x004e4942 // "BIN\0"
const COMPONENT_TYPE_FLOAT = 5126

interface GlbAccessor {
  bufferView?: number
  byteOffset?: number
  componentType: number
  count: number
  type: string
  min?: number[]
  max?: number[]
}

interface GlbBufferView {
  buffer: number
  byteOffset?: number
  byteLength: number
  byteStride?: number
}

interface GlbAnimationChannel {
  sampler: number
  target?: { node?: number; path?: string }
}

interface GlbAnimationSampler {
  input: number
  output: number
  interpolation?: string
}

interface GlbAnimation {
  name?: string
  channels?: GlbAnimationChannel[]
  samplers?: GlbAnimationSampler[]
}

interface GlbRoot {
  buffers?: Array<{ byteLength: number; uri?: string }>
  bufferViews?: GlbBufferView[]
  accessors?: GlbAccessor[]
  meshes?: Array<{ primitives?: Array<{ targets?: unknown[] }> }>
  nodes?: Array<{ mesh?: number }>
  animations?: GlbAnimation[]
}

interface ParsedGlb {
  json: GlbRoot
  bin: Uint8Array | null
}

function parseGlb(bytes: Uint8Array): ParsedGlb | null {
  if (bytes.byteLength < 20) return null
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (dv.getUint32(0, true) !== GLB_MAGIC) return null
  if (dv.getUint32(4, true) !== GLB_VERSION) return null
  const totalLen = dv.getUint32(8, true)
  if (totalLen > bytes.byteLength || totalLen < 20) return null

  const jsonLen = dv.getUint32(12, true)
  const jsonType = dv.getUint32(16, true)
  if (jsonType !== CHUNK_JSON || 20 + jsonLen > totalLen) return null

  let json: GlbRoot
  try {
    const text = new TextDecoder().decode(bytes.subarray(20, 20 + jsonLen))
    const parsed = JSON.parse(text) as unknown
    if (!parsed || typeof parsed !== 'object') return null
    json = parsed as GlbRoot
  } catch {
    return null
  }

  let bin: Uint8Array | null = null
  const binHeaderOff = 20 + jsonLen
  if (binHeaderOff + 8 <= totalLen) {
    const binLen = dv.getUint32(binHeaderOff, true)
    const binType = dv.getUint32(binHeaderOff + 4, true)
    if (binType === CHUNK_BIN && binHeaderOff + 8 + binLen <= totalLen) {
      bin = bytes.subarray(binHeaderOff + 8, binHeaderOff + 8 + binLen)
    }
  }

  return { json, bin }
}

function readClipNames(json: GlbRoot): string[] {
  if (!Array.isArray(json.animations)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const anim of json.animations) {
    const name = typeof anim?.name === 'string' ? anim.name.trim() : ''
    if (name && !seen.has(name)) {
      seen.add(name)
      out.push(name)
    }
  }
  return out
}

/** Extracts unique non-empty glTF animation clip names from a GLB binary. */
export function extractGlbAnimationNames(bytes: Uint8Array): string[] {
  const parsed = parseGlb(bytes)
  return parsed ? readClipNames(parsed.json) : []
}

function morphTargetCountForNode(json: GlbRoot, nodeIndex: number): number {
  const node = json.nodes?.[nodeIndex]
  if (!node || typeof node.mesh !== 'number') return 0
  const mesh = json.meshes?.[node.mesh]
  const targets = mesh?.primitives?.[0]?.targets
  return Array.isArray(targets) ? targets.length : 0
}

function pad4(n: number): number {
  return (n + 3) & ~3
}

/**
 * Inspects a GLB for Decentraland deployment.
 * - Always extracts animation clip names.
 * - Converts multi-target (`N > 1`) `CUBICSPLINE` morph-target `weights` samplers to `LINEAR`.
 * - Returns the original `bytes` reference (`modified: false`) when no fixup is needed.
 */
export function sanitizeGlbForDcl(bytes: Uint8Array): { bytes: Uint8Array; modified: boolean; animations: string[] } {
  const parsed = parseGlb(bytes)
  if (!parsed) return { bytes, modified: false, animations: [] }

  const { json, bin } = parsed
  const animations = readClipNames(json)
  if (
    !bin ||
    !Array.isArray(json.animations) ||
    !Array.isArray(json.accessors) ||
    !Array.isArray(json.bufferViews) ||
    !Array.isArray(json.buffers) ||
    json.buffers.length === 0
  ) {
    return { bytes, modified: false, animations }
  }

  const extraChunks: Uint8Array[] = []
  let binCursor = pad4(bin.byteLength)
  const initialPadding = binCursor - bin.byteLength
  if (initialPadding > 0) extraChunks.push(new Uint8Array(initialPadding))

  let modified = false

  for (const anim of json.animations) {
    if (!Array.isArray(anim.channels) || !Array.isArray(anim.samplers)) continue
    // Track sampler indices already converted in this animation (in case multiple channels share one)
    const converted = new Set<number>()

    for (const ch of anim.channels) {
      if (ch.target?.path !== 'weights' || typeof ch.target.node !== 'number') continue
      const samplerIdx = ch.sampler
      if (converted.has(samplerIdx)) continue
      const sampler = anim.samplers[samplerIdx]
      if (!sampler || sampler.interpolation !== 'CUBICSPLINE') continue

      const targetCount = morphTargetCountForNode(json, ch.target.node)
      if (targetCount <= 1) continue

      const inputAcc = json.accessors[sampler.input]
      const outputAcc = json.accessors[sampler.output]
      if (
        !inputAcc ||
        !outputAcc ||
        outputAcc.componentType !== COMPONENT_TYPE_FLOAT ||
        outputAcc.type !== 'SCALAR' ||
        typeof outputAcc.bufferView !== 'number'
      ) {
        continue
      }

      const keyCount = inputAcc.count
      const expectedCubicCount = keyCount * targetCount * 3
      if (keyCount <= 0 || outputAcc.count !== expectedCubicCount) continue

      const bv = json.bufferViews[outputAcc.bufferView]
      if (!bv || bv.buffer !== 0 || (bv.byteStride && bv.byteStride !== 4)) continue

      const srcOffset = (bv.byteOffset ?? 0) + (outputAcc.byteOffset ?? 0)
      const srcByteLen = expectedCubicCount * 4
      if (srcOffset < 0 || srcOffset + srcByteLen > bin.byteLength) continue

      const srcView = new DataView(bin.buffer, bin.byteOffset + srcOffset, srcByteLen)
      const linearCount = keyCount * targetCount
      const linearBytes = new Uint8Array(linearCount * 4)
      const dstView = new DataView(linearBytes.buffer)

      let minVal = Infinity
      let maxVal = -Infinity
      for (let k = 0; k < keyCount; k++) {
        // glTF 2.0 CUBICSPLINE layout per keyframe k:
        // [inTangent_0..inTangent_{N-1}, value_0..value_{N-1}, outTangent_0..outTangent_{N-1}]
        const valueBlockBase = (k * 3 + 1) * targetCount
        const dstBase = k * targetCount
        for (let t = 0; t < targetCount; t++) {
          const v = srcView.getFloat32((valueBlockBase + t) * 4, true)
          dstView.setFloat32((dstBase + t) * 4, v, true)
          if (v < minVal) minVal = v
          if (v > maxVal) maxVal = v
        }
      }

      const newBvIndex = json.bufferViews.length
      json.bufferViews.push({
        buffer: 0,
        byteOffset: binCursor,
        byteLength: linearBytes.byteLength,
      })

      const newAccIndex = json.accessors.length
      json.accessors.push({
        bufferView: newBvIndex,
        componentType: COMPONENT_TYPE_FLOAT,
        count: linearCount,
        type: 'SCALAR',
        ...(Number.isFinite(minVal) && Number.isFinite(maxVal) ? { min: [minVal], max: [maxVal] } : {}),
      })

      extraChunks.push(linearBytes)
      binCursor += linearBytes.byteLength

      sampler.interpolation = 'LINEAR'
      sampler.output = newAccIndex
      converted.add(samplerIdx)
      modified = true
    }
  }

  if (!modified) return { bytes, modified: false, animations }

  const binPaddedLen = pad4(binCursor)
  const trailingBinPad = binPaddedLen - binCursor
  if (trailingBinPad > 0) extraChunks.push(new Uint8Array(trailingBinPad))

  json.buffers[0].byteLength = binPaddedLen

  const jsonRaw = new TextEncoder().encode(JSON.stringify(json))
  const jsonPaddedLen = pad4(jsonRaw.byteLength)
  const totalLen = 12 + 8 + jsonPaddedLen + 8 + binPaddedLen

  const out = new Uint8Array(totalLen)
  const outView = new DataView(out.buffer)
  outView.setUint32(0, GLB_MAGIC, true)
  outView.setUint32(4, GLB_VERSION, true)
  outView.setUint32(8, totalLen, true)

  // JSON chunk (space-padded to 4-byte alignment per glTF 2.0 spec)
  outView.setUint32(12, jsonPaddedLen, true)
  outView.setUint32(16, CHUNK_JSON, true)
  out.set(jsonRaw, 20)
  for (let i = jsonRaw.byteLength; i < jsonPaddedLen; i++) out[20 + i] = 0x20

  // BIN chunk (null-padded to 4-byte alignment per glTF 2.0 spec)
  const binChunkOff = 20 + jsonPaddedLen
  outView.setUint32(binChunkOff, binPaddedLen, true)
  outView.setUint32(binChunkOff + 4, CHUNK_BIN, true)
  let writeOff = binChunkOff + 8
  out.set(bin, writeOff)
  writeOff += bin.byteLength
  for (const chunk of extraChunks) {
    out.set(chunk, writeOff)
    writeOff += chunk.byteLength
  }

  return { bytes: out, modified: true, animations }
}
