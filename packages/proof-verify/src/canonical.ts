/**
 * RFC 8785 (JSON Canonicalization Scheme) + Web Crypto SHA-384 / SHA-256 + base64url helpers.
 * Zero external dependencies — runs identically in modern browsers and Node 20+.
 */

export const PROOF_V1_CHALLENGE_DOMAIN = 'virvi-proof:artifact:v1'
export const PROOF_V1_EVENT_DOMAIN = 'virvi-proof:event:v1'
export const PROOF_V2_CHALLENGE_DOMAIN = 'virvi-proof:artifact:v2'
export const PROOF_V2_PQ_KEY_DOMAIN = 'virvi-proof:pq-key:v2'
export const PROOF_V2_EVENT_DOMAIN = 'virvi-proof:event:v2'
export const MAX_PROOF_BYTES = 65_536 // 64 KB — supports ML-DSA-65 / ML-DSA-87 hybrid signatures

const MAX_CANONICAL_DEPTH = 64

export function canonicalJson(value: unknown, depth = 0): string {
  if (depth > MAX_CANONICAL_DEPTH) {
    throw new Error('Maximum canonical JSON nesting depth exceeded')
  }
  if (value === null) return 'null'
  const t = typeof value
  if (t === 'boolean') return value ? 'true' : 'false'
  if (t === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error('Cannot canonically serialize non-finite number')
    }
    return Object.is(value, -0) ? '0' : JSON.stringify(value)
  }
  if (t === 'string') return JSON.stringify(value)
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : canonicalJson(item, depth + 1))).join(',')}]`
  }
  if (t === 'object') {
    const obj = value as Record<string, unknown>
    const keys = Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k], depth + 1)}`).join(',')}}`
  }
  throw new Error(`Unsupported canonical JSON type: ${t}`)
}

export function utf8Encode(str: string): Uint8Array<ArrayBuffer> {
  const bytes = new TextEncoder().encode(str)
  const out = new Uint8Array(new ArrayBuffer(bytes.byteLength))
  out.set(bytes)
  return out
}

export function utf8Decode(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function base64UrlToBytes(input: string): Uint8Array<ArrayBuffer> {
  if (typeof input !== 'string' || input.length % 4 === 1 || !/^[A-Za-z0-9_-]*$/.test(input)) {
    throw new Error('Invalid base64url string')
  }
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4)
  const binary = atob(padded)
  const out = new Uint8Array(new ArrayBuffer(binary.length))
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i)
  }
  return out
}

export function bytesToHex(bytes: Uint8Array): string {
  let hex = ''
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0')
  }
  return hex
}

export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i]
  }
  return diff === 0
}

export async function sha256(data: Uint8Array<ArrayBuffer> | string): Promise<Uint8Array<ArrayBuffer>> {
  const input = typeof data === 'string' ? utf8Encode(data) : data
  const digest = await globalThis.crypto.subtle.digest('SHA-256', input)
  return new Uint8Array(digest)
}

export async function sha256Hex(data: Uint8Array<ArrayBuffer> | string): Promise<string> {
  return bytesToHex(await sha256(data))
}

export async function sha384(data: Uint8Array<ArrayBuffer> | string): Promise<Uint8Array<ArrayBuffer>> {
  const input = typeof data === 'string' ? utf8Encode(data) : data
  const digest = await globalThis.crypto.subtle.digest('SHA-384', input)
  return new Uint8Array(digest)
}

export async function sha384Hex(data: Uint8Array<ArrayBuffer> | string): Promise<string> {
  return bytesToHex(await sha384(data))
}

export async function sha384Base64Url(data: Uint8Array<ArrayBuffer> | string): Promise<string> {
  return bytesToBase64Url(await sha384(data))
}
