/**
 * Outbound URL guard — refuses callback targets that point inside our network.
 *
 * Every resolved address must be public; a hostname with one private record is refused.
 */

import { promises as dns } from 'node:dns'
import { isIP } from 'node:net'

export class UnsafeUrlError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UnsafeUrlError'
  }
}

export interface PublicUrlOptions {
  allowPrivate?: boolean
  lookup?: (host: string) => Promise<string[]>
}

export const defaultLookup = async (host: string) => (await dns.lookup(host, { all: true })).map((r) => r.address)

function isPrivateV4(ip: string): boolean {
  const [a, b, c] = ip.split('.').map(Number)
  return (
    a === 0 ||
    a === 10 ||
    (a === 100 && b >= 64 && b <= 127) ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) || // 192.0.0.0/24 (IETF protocol assignments), TEST-NET-1
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) || // 198.18.0.0/15 (benchmarking)
    (a === 198 && b === 51 && c === 100) || // TEST-NET-2
    (a === 203 && b === 0 && c === 113) || // TEST-NET-3
    a >= 224 // 224/4, 240/4 and 255.255.255.255
  )
}

/** The IPv4 address in two 16-bit groups. */
const v4Of = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`

/** Expand an IPv6 literal to eight 16-bit groups (embedded dotted IPv4 becomes two groups). */
function expandV6(ip: string): number[] {
  let s = ip.split('%')[0].toLowerCase()
  const dotted = s.match(/(\d+\.\d+\.\d+\.\d+)$/)
  if (dotted) {
    const [a, b, c, d] = dotted[1].split('.').map(Number)
    s = s.slice(0, -dotted[1].length) + ((a << 8) | b).toString(16) + ':' + ((c << 8) | d).toString(16)
  }
  const [head, tail] = s.split('::')
  const h = head ? head.split(':') : []
  const t = tail === undefined ? [] : tail ? tail.split(':') : []
  const fill = tail === undefined ? [] : new Array(8 - h.length - t.length).fill('0')
  return [...h, ...fill, ...t].map((g) => parseInt(g, 16))
}

function isPrivateV6(ip: string): boolean {
  const g = expandV6(ip)
  if (g.length !== 8 || g.some(Number.isNaN)) return true
  if (g.slice(0, 7).every((x) => x === 0) && g[7] <= 1) return true // :: and ::1
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true // 100::/64 discard-only (RFC 6666)
  if ((g[0] & 0xfe00) === 0xfc00) return true // fc00::/7 unique local
  if ((g[0] & 0xffc0) === 0xfe80) return true // fe80::/10 link-local
  if ((g[0] & 0xffc0) === 0xfec0) return true // fec0::/10 deprecated site-local (RFC 3879)
  if ((g[0] & 0xff00) === 0xff00) return true // ff00::/8 multicast
  if (g[0] === 0x2001 && g[1] === 0x0000) return true // 2001::/32 Teredo tunneling (RFC 4380)
  if (g[0] === 0x2001 && g[1] === 0x0002 && g[2] === 0x0000) return true // 2001:2::/48 benchmarking (RFC 5180)
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true // 2001:db8::/32 documentation (RFC 3849)
  // IPv4-mapped (::ffff:a.b.c.d), deprecated IPv4-compatible (::a.b.c.d), and SIIT IPv4-translated (::ffff:0:a.b.c.d)
  const mapped = g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff
  const compat = g.slice(0, 6).every((x) => x === 0)
  const translated = g.slice(0, 4).every((x) => x === 0) && g[4] === 0xffff && g[5] === 0
  if (mapped || compat || translated) return isPrivateV4(v4Of(g[6], g[7]))
  // NAT64 (64:ff9b::/96, RFC 6052) and 6to4 (2002:a.b.c.d::/48) reach the IPv4 they carry: private if it is. A public
  // one stays allowed: DNS64 networks name every IPv4-only host this way, and it reaches nothing a plain IPv4 doesn't.
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return isPrivateV4(v4Of(g[6], g[7]))
  if (g[0] === 0x2002) return isPrivateV4(v4Of(g[1], g[2]))
  // Local-use NAT64 (64:ff9b:1::/48, RFC 8215): a site's own translator, whatever IPv4 it carries
  if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 1) return true
  return false
}

export function isPrivateAddress(ip: string): boolean {
  const kind = isIP(ip)
  if (kind === 4) return isPrivateV4(ip)
  if (kind === 6) return isPrivateV6(ip)
  return true // not an address we can classify
}

export function isPrivateHostname(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.+$/, '')
  return (
    host === 'localhost' ||
    host === 'ip6-localhost' ||
    host === 'ip6-loopback' ||
    host.endsWith('.localhost') ||
    host === 'localdomain' ||
    host.endsWith('.localdomain') ||
    host.endsWith('.internal') ||
    host.endsWith('.flycast') ||
    host.endsWith('.local') ||
    host.endsWith('.home.arpa') ||
    host.endsWith('.lan')
  )
}

export async function assertPublicHttpUrl(url: string, opts: PublicUrlOptions = {}): Promise<URL> {
  if (typeof url !== 'string' || /[\x00-\x1f\x7f]/.test(url)) {
    throw new UnsafeUrlError('Invalid URL')
  }
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new UnsafeUrlError('Invalid URL')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new UnsafeUrlError('Only http and https URLs are allowed')
  }
  if (parsed.username || parsed.password) {
    throw new UnsafeUrlError('URLs with embedded credentials are not allowed')
  }
  if (opts.allowPrivate) return parsed

  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.+$/, '')
  if (isPrivateHostname(host)) {
    throw new UnsafeUrlError('Host is not public')
  }

  let addresses: string[]
  if (isIP(host)) {
    addresses = [host]
  } else {
    try {
      addresses = await (opts.lookup ?? defaultLookup)(host)
    } catch {
      throw new UnsafeUrlError('Host did not resolve')
    }
  }
  if (addresses.length === 0 || addresses.some(isPrivateAddress)) {
    throw new UnsafeUrlError('Host resolves to a non-public address')
  }
  return parsed
}
