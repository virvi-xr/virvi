import { describe, it, expect } from 'vitest'
import { extractGlbAnimationNames, sanitizeGlbForDcl } from '../src/services/dcl/glb-animations.js'

/** Builds a minimal valid GLB v2 from a JSON object and a BIN payload. */
function makeGlb(json: Record<string, unknown>, bin: Uint8Array): Uint8Array {
  const jsonRaw = new TextEncoder().encode(JSON.stringify(json))
  const jsonPad = (jsonRaw.byteLength + 3) & ~3
  const binPad = (bin.byteLength + 3) & ~3
  const total = 12 + 8 + jsonPad + 8 + binPad
  const out = new Uint8Array(total)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, 0x46546c67, true)
  dv.setUint32(4, 2, true)
  dv.setUint32(8, total, true)
  dv.setUint32(12, jsonPad, true)
  dv.setUint32(16, 0x4e4f534a, true)
  out.set(jsonRaw, 20)
  for (let i = jsonRaw.byteLength; i < jsonPad; i++) out[20 + i] = 0x20
  const binOff = 20 + jsonPad
  dv.setUint32(binOff, binPad, true)
  dv.setUint32(binOff + 4, 0x004e4942, true)
  out.set(bin, binOff + 8)
  return out
}

function makeMorphGlb(opts: {
  clipName: string
  interpolation: 'CUBICSPLINE' | 'LINEAR'
  targetCount: number
  times: number[]
  values: number[]
}): Uint8Array {
  const timesBytes = new Uint8Array(new Float32Array(opts.times).buffer)
  const valsBytes = new Uint8Array(new Float32Array(opts.values).buffer)
  const bin = new Uint8Array(timesBytes.byteLength + valsBytes.byteLength)
  bin.set(timesBytes, 0)
  bin.set(valsBytes, timesBytes.byteLength)

  const json = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: bin.byteLength }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: timesBytes.byteLength },
      { buffer: 0, byteOffset: timesBytes.byteLength, byteLength: valsBytes.byteLength },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: opts.times.length, type: 'SCALAR' },
      { bufferView: 1, componentType: 5126, count: opts.values.length, type: 'SCALAR' },
    ],
    meshes: [
      {
        name: 'Flow_Arches',
        primitives: [{ targets: Array.from({ length: opts.targetCount }, () => ({ POSITION: 0 })) }],
      },
    ],
    nodes: [{ name: 'Flow_Arches', mesh: 0 }],
    animations: [
      {
        name: opts.clipName,
        samplers: [{ input: 0, output: 1, interpolation: opts.interpolation }],
        channels: [{ sampler: 0, target: { node: 0, path: 'weights' } }],
      },
    ],
  }
  return makeGlb(json, bin)
}

function decodeGlb(bytes: Uint8Array) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const jsonLen = dv.getUint32(12, true)
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLen)))
  const binOff = 20 + jsonLen
  const binLen = dv.getUint32(binOff, true)
  const bin = bytes.subarray(binOff + 8, binOff + 8 + binLen)
  return { json, bin }
}

describe('glb-animations', () => {
  it('returns empty animations and untouched bytes for non-GLB input', () => {
    const raw = new TextEncoder().encode('not a glb')
    expect(extractGlbAnimationNames(raw)).toEqual([])
    const res = sanitizeGlbForDcl(raw)
    expect(res.modified).toBe(false)
    expect(res.bytes).toBe(raw)
    expect(res.animations).toEqual([])
  })

  it('converts multi-target CUBICSPLINE morph-weight samplers to LINEAR using the glTF 2.0 middle value block', () => {
    // 2 keyframes, 3 morph targets (N = 3)
    // glTF 2.0 CUBICSPLINE layout per keyframe: [in0, in1, in2, val0, val1, val2, out0, out1, out2]
    const cubicValues = [
      // keyframe 0 (t = 0.0)
      9.1, 9.2, 9.3, // in-tangents (must be discarded)
      0.25, 0.5, 0.75, // actual morph weights
      -4.1, -4.2, -4.3, // out-tangents (must be discarded)
      // keyframe 1 (t = 1.0)
      8.1, 8.2, 8.3, // in-tangents
      1.0, 0.0, 0.5, // actual morph weights
      -3.1, -3.2, -3.3, // out-tangents
    ]
    const glb = makeMorphGlb({
      clipName: 'FountainFlow',
      interpolation: 'CUBICSPLINE',
      targetCount: 3,
      times: [0, 1],
      values: cubicValues,
    })

    const res = sanitizeGlbForDcl(glb)
    expect(res.modified).toBe(true)
    expect(res.animations).toEqual(['FountainFlow'])
    expect(res.bytes.byteLength % 4).toBe(0)

    const { json, bin } = decodeGlb(res.bytes)
    const sampler = json.animations[0].samplers[0]
    expect(sampler.interpolation).toBe('LINEAR')

    const acc = json.accessors[sampler.output]
    expect(acc.count).toBe(6) // 2 keyframes * 3 targets
    expect(acc.componentType).toBe(5126)
    expect(acc.type).toBe('SCALAR')
    expect(acc.min).toEqual([0])
    expect(acc.max).toEqual([1])

    const bv = json.bufferViews[acc.bufferView]
    const dv = new DataView(bin.buffer, bin.byteOffset + bv.byteOffset, bv.byteLength)
    const got = Array.from({ length: 6 }, (_, i) => dv.getFloat32(i * 4, true))
    expect(got).toEqual([0.25, 0.5, 0.75, 1.0, 0.0, 0.5])

    // Sanitizing an already-sanitized GLB is a no-op
    const second = sanitizeGlbForDcl(res.bytes)
    expect(second.modified).toBe(false)
    expect(second.bytes).toBe(res.bytes)
    expect(second.animations).toEqual(['FountainFlow'])
  })

  it('leaves LINEAR morph animations and single-target CUBICSPLINE animations untouched', () => {
    const linear = makeMorphGlb({
      clipName: 'Waves',
      interpolation: 'LINEAR',
      targetCount: 3,
      times: [0, 1],
      values: [0, 0.5, 1, 1, 0.5, 0],
    })
    const resLinear = sanitizeGlbForDcl(linear)
    expect(resLinear.modified).toBe(false)
    expect(resLinear.bytes).toBe(linear)
    expect(resLinear.animations).toEqual(['Waves'])

    const single = makeMorphGlb({
      clipName: 'Blink',
      interpolation: 'CUBICSPLINE',
      targetCount: 1,
      times: [0, 1],
      values: [0, 0, 0, 0, 1, 0],
    })
    const resSingle = sanitizeGlbForDcl(single)
    expect(resSingle.modified).toBe(false)
    expect(resSingle.bytes).toBe(single)
    expect(resSingle.animations).toEqual(['Blink'])
  })
})
