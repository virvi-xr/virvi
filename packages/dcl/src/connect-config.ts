import type { VirviInitConfig } from '@virvixr/shared'

export type VirviEnv = 'dev' | 'staging' | 'prod'

/**
 * The smart item's env field is free text in Creator Hub. Known names match in any case ('production' is prod);
 * anything else runs against prod, with a warning to log, so a typo is never silent.
 */
export function normaliseEnv(v: string): { env: VirviEnv; warning: string | null } {
  const t = (v ?? '').trim().toLowerCase()
  if (t === 'dev' || t === 'staging' || t === 'prod') return { env: t, warning: null }
  if (t === '' || t === 'production') return { env: 'prod', warning: null }
  return { env: 'prod', warning: `[Virvi] Unknown env "${String(v).trim()}", using prod.` }
}

/** Blank or Virvi's own address: use the env's default server. */
const isDefaultServer = (url: string) => !url.trim() || /^https:\/\/virvi\.io\/?$/i.test(url.trim())

const SAFE_HTTP_RE = /^https?:\/\/([^\s/?#:@\\\x00-\x1f\x7f]+)(?::(\d{1,5}))?(?:[/?#][^\s\x00-\x1f\x7f]*)?$/i
const SAFE_WS_RE = /^wss?:\/\/([^\s/?#:@\\\x00-\x1f\x7f]+)(?::(\d{1,5}))?(?:[/?#][^\s\x00-\x1f\x7f]*)?$/i

function isSafeEndpoint(raw: string, re: RegExp): boolean {
  if (!raw || raw.length > 2000) return false
  const m = re.exec(raw)
  if (!m) return false
  if (m[2] !== undefined) {
    const port = Number(m[2])
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false
  }
  return true
}

/**
 * The createVirvi config for the Creator Hub smart item's settings. Switching analytics off in the smart item turns
 * off visitor analytics for the scene (createVirvi starts them unless `analytics` is false). A custom server sets the
 * API address and, unless `wssUrl` is given separately, the WebSocket address derived from it (https becomes wss).
 */
export function smartItemConfig(o: {
  sceneId: string
  serverUrl: string
  wssUrl?: string
  env: VirviEnv
  enableHud: boolean
  enableAnalytics: boolean
  debug?: boolean
}): Partial<VirviInitConfig> & { enableHud?: boolean } {
  const server = o.serverUrl.trim()
  const wss = (o.wssUrl ?? '').trim()
  const customServer = !isDefaultServer(server) && isSafeEndpoint(server, SAFE_HTTP_RE) ? server : ''
  const customWss = isSafeEndpoint(wss, SAFE_WS_RE) ? wss : ''
  return {
    env: o.env,
    enableHud: o.enableHud,
    ...(o.enableAnalytics ? {} : { analytics: false }),
    // Only set sceneId if actually provided (empty string = no scene)
    ...(o.sceneId ? { sceneId: o.sceneId } : {}),
    ...(customServer ? { apiUrl: customServer, wssUrl: customWss || customServer.replace(/^http(s?):\/\//i, (_, s) => `ws${s.toLowerCase()}://`) } : {}),
    ...(!customServer && customWss ? { wssUrl: customWss } : {}),
    ...(o.debug ? { debug: true } : {}),
  }
}
