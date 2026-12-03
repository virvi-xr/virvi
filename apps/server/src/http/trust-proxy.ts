/**
 * Safe Fastify `trustProxy` predicate backed by `TRUST_PROXY_HOPS`.
 *
 * Fastify 5.12+ fails closed on numeric `trustProxy` because hop-count-only
 * trust lets direct internet clients spoof `X-Forwarded-*` headers. This helper
 * verifies that the immediate TCP peer (hop 0) is on a local/private/CGNAT
 * reverse-proxy network (Railway, Fly, Docker, nginx, Caddy, loopback) before
 * peeling up to `hops` forwarded entries.
 */

function stripIpv4MappedPrefix(address: string): string {
  const lower = address.trim().toLowerCase()
  return lower.startsWith('::ffff:') ? lower.slice(7) : lower
}

/** True when `address` is a loopback, link-local, RFC 1918 private, RFC 6598 CGNAT, or IPv6 ULA peer. */
export function isTrustedProxyPeer(rawAddress: string): boolean {
  const addr = stripIpv4MappedPrefix(rawAddress)
  if (!addr) return false

  // IPv4
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(addr)
  if (ipv4) {
    const a = Number(ipv4[1])
    const b = Number(ipv4[2])
    const c = Number(ipv4[3])
    const d = Number(ipv4[4])
    if (a > 255 || b > 255 || c > 255 || d > 255) return false
    if (a === 127) return true // 127.0.0.0/8 loopback
    if (a === 10) return true // 10.0.0.0/8 RFC 1918
    if (a === 172 && b >= 16 && b <= 31) return true // 172.16.0.0/12 RFC 1918
    if (a === 192 && b === 168) return true // 192.168.0.0/16 RFC 1918
    if (a === 169 && b === 254) return true // 169.254.0.0/16 link-local
    if (a === 100 && b >= 64 && b <= 127) return true // 100.64.0.0/10 RFC 6598 (Railway/Fly internal)
    return false
  }

  // IPv6
  if (addr === '::1') return true // loopback
  if (addr.startsWith('fc') || addr.startsWith('fd')) return true // fc00::/7 ULA (Railway private mesh)
  if (/^fe[89ab][0-9a-f]:/.test(addr)) return true // fe80::/10 link-local
  return false
}

export function buildTrustProxy(hops: number): false | ((address: string, hop: number) => boolean) {
  if (!Number.isFinite(hops) || hops <= 0) return false
  return (address: string, hop: number) => (hop === 0 ? isTrustedProxyPeer(address) : hop < hops)
}
