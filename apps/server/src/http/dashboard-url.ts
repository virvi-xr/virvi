import { config } from '../config.js'
import { isStrictApiPath } from '../middleware/security-headers.js'

/** Absolute browser links for emails and checkout returns. Keep any configured dashboard path prefix. */
export function dashboardUrl(path: `/${string}` | '' = ''): string {
  return `${config.webAppUrl.replace(/\/+$/, '')}${path}`
}

/** Only the configured API host redirects. A single-host install never redirects to itself. */
export function dashboardRedirect(publicUrl: string, webAppUrl: string) {
  const api = new URL(publicUrl)
  const web = new URL(webAppUrl)
  const hosts = new Set([api.host])
  if (!api.port) hosts.add(`${api.hostname}:${api.protocol === 'https:' ? 443 : 80}`)
  const base = webAppUrl.replace(/\/+$/, '')
  return (host: string, url: string): string | null => {
    if (api.host === web.host || !hosts.has(host.toLowerCase()) || !url.startsWith('/')) return null
    const path = url.split('?', 1)[0]
    // Keep all of /api (including Swagger), machine protocols, uploads, and build data in place.
    if (isStrictApiPath(path) || path.startsWith('/api/') || path.startsWith('/_next/') || path === '/release-manifest.json') return null
    // Prefix the original path and query verbatim. Resolving it as a URL could let a
    // path beginning with // replace the destination host.
    return base + url
  }
}
