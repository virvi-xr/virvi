import { describe, expect, it } from 'vitest'
import { encodeSetBaseUriCalldata } from './beat-contracts'

describe('encodeSetBaseUriCalldata', () => {
  it('encodes setBaseURI(string) with exact 0x55f804b3 selector and ABI string layout', () => {
    const uri = 'https://virvi.io/api/beats/metadata/polygon/0x1111111111111111111111111111111111111111/'
    const encoded = encodeSetBaseUriCalldata(uri)
    // Selector: keccak256("setBaseURI(string)")[0..4] = 0x55f804b3
    expect(encoded.startsWith('0x55f804b3')).toBe(true)
    const payload = encoded.slice(10)
    // Word 0: dynamic string offset = 0x20 (32)
    expect(payload.slice(0, 64)).toBe('0'.repeat(62) + '20')
    // Word 1: byte length
    const expectedLen = new TextEncoder().encode(uri).length
    expect(Number.parseInt(payload.slice(64, 128), 16)).toBe(expectedLen)
    // Payload bytes decode back to exact URI and are 32-byte padded
    const dataHex = payload.slice(128)
    expect(dataHex.length % 64).toBe(0)
    const rawBytes = new Uint8Array(expectedLen)
    for (let i = 0; i < expectedLen; i++) {
      rawBytes[i] = Number.parseInt(dataHex.slice(i * 2, i * 2 + 2), 16)
    }
    expect(new TextDecoder().decode(rawBytes)).toBe(uri)
  })
})
