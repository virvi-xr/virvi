/**
 * Strict ASN.1 DER ↔ IEEE P1363 raw (R || S) ECDSA signature conversion helpers.
 *
 * WebAuthn authenticators emit ASN.1 DER-encoded ECDSA signatures, whereas Web Crypto
 * (`crypto.subtle.verify`) expects fixed-width IEEE P1363 `R || S` (64 bytes for P-256,
 * 96 bytes for P-384). Future JWS/ES256 support uses raw `R || S` directly.
 */

export function derToRawEcdsa(der: Uint8Array, coordinateBytes: number): Uint8Array<ArrayBuffer> {
  let offset = 0
  if (der.length < 8 || der[offset++] !== 0x30) {
    throw new Error('Malformed ECDSA DER signature: missing SEQUENCE tag')
  }

  let seqLen = der[offset++]
  if (seqLen & 0x80) {
    const lenBytes = seqLen & 0x7f
    if (lenBytes === 0 || lenBytes > 2 || offset + lenBytes > der.length) {
      throw new Error('Malformed ECDSA DER signature: invalid SEQUENCE length')
    }
    seqLen = 0
    for (let i = 0; i < lenBytes; i++) {
      seqLen = (seqLen << 8) | der[offset++]
    }
    if ((lenBytes === 1 && seqLen < 128) || (lenBytes === 2 && seqLen < 256)) {
      throw new Error('Malformed ECDSA DER signature: non-canonical SEQUENCE length')
    }
  }
  if (offset + seqLen !== der.length) {
    throw new Error('Malformed ECDSA DER signature: length mismatch or trailing bytes')
  }

  function readInteger(): Uint8Array {
    if (offset >= der.length || der[offset++] !== 0x02) {
      throw new Error('Malformed ECDSA DER signature: missing INTEGER tag')
    }
    if (offset >= der.length) {
      throw new Error('Malformed ECDSA DER signature: truncated INTEGER length')
    }
    let len = der[offset++]
    if (len & 0x80) {
      const lenBytes = len & 0x7f
      if (lenBytes !== 1 || offset >= der.length) {
        throw new Error('Malformed ECDSA DER signature: invalid INTEGER length')
      }
      len = der[offset++]
      if (len < 128) {
        throw new Error('Malformed ECDSA DER signature: non-canonical INTEGER length')
      }
    }
    if (len === 0 || offset + len > der.length) {
      throw new Error('Malformed ECDSA DER signature: truncated INTEGER value')
    }
    const slice = der.subarray(offset, offset + len)
    offset += len
    if ((slice[0] & 0x80) !== 0) {
      throw new Error('Malformed ECDSA DER signature: negative INTEGER')
    }
    // Strip single leading zero sign-padding byte if present
    let start = 0
    if (slice.length > 1 && slice[0] === 0x00) {
      if ((slice[1] & 0x80) === 0) {
        throw new Error('Malformed ECDSA DER signature: non-canonical INTEGER padding')
      }
      start = 1
    }
    const stripped = slice.subarray(start)
    if (stripped.length > coordinateBytes) {
      throw new Error('Malformed ECDSA DER signature: INTEGER exceeds curve coordinate size')
    }
    if (stripped.every((b) => b === 0)) {
      throw new Error('Malformed ECDSA DER signature: zero INTEGER')
    }
    return stripped
  }

  const r = readInteger()
  const s = readInteger()
  if (offset !== der.length) {
    throw new Error('Malformed ECDSA DER signature: unexpected trailing bytes')
  }

  const raw = new Uint8Array(new ArrayBuffer(coordinateBytes * 2))
  raw.set(r, coordinateBytes - r.length)
  raw.set(s, coordinateBytes * 2 - s.length)
  return raw
}

export function rawEcdsaToDer(raw: Uint8Array, coordinateBytes: number): Uint8Array<ArrayBuffer> {
  if (raw.length !== coordinateBytes * 2) {
    throw new Error(`Expected ${coordinateBytes * 2}-byte raw ECDSA signature`)
  }
  function encodeInt(part: Uint8Array): Uint8Array {
    let start = 0
    while (start < part.length - 1 && part[start] === 0x00) start++
    const trimmed = part.subarray(start)
    const needsZero = (trimmed[0] & 0x80) !== 0
    const out = new Uint8Array(2 + (needsZero ? 1 : 0) + trimmed.length)
    out[0] = 0x02
    out[1] = trimmed.length + (needsZero ? 1 : 0)
    if (needsZero) {
      out[2] = 0x00
      out.set(trimmed, 3)
    } else {
      out.set(trimmed, 2)
    }
    return out
  }

  const r = encodeInt(raw.subarray(0, coordinateBytes))
  const s = encodeInt(raw.subarray(coordinateBytes))
  const seqLen = r.length + s.length
  const header = seqLen >= 128 ? Uint8Array.of(0x30, 0x81, seqLen) : Uint8Array.of(0x30, seqLen)
  const out = new Uint8Array(new ArrayBuffer(header.length + seqLen))
  out.set(header, 0)
  out.set(r, header.length)
  out.set(s, header.length + r.length)
  return out
}
