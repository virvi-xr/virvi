import type { VirviInitConfig } from '@virvixr/shared'

/**
 * The createVirvi config for the Creator Hub smart item's settings. Switching analytics off in the smart item turns
 * off visitor analytics for the scene (createVirvi starts them unless `analytics` is false).
 */
export function smartItemConfig(o: {
  sceneId: string
  serverUrl: string
  env: 'dev' | 'staging' | 'prod'
  enableHud: boolean
  enableAnalytics: boolean
}): Partial<VirviInitConfig> & { enableHud?: boolean } {
  return {
    env: o.env,
    enableHud: o.enableHud,
    ...(o.enableAnalytics ? {} : { analytics: false }),
    // Only set sceneId if actually provided (empty string = no scene)
    ...(o.sceneId ? { sceneId: o.sceneId } : {}),
    ...(o.serverUrl && o.serverUrl !== 'https://virvi.io' ? {
      apiUrl: o.serverUrl,
      wssUrl: o.serverUrl.replace(/^http/, 'ws'),
    } : {}),
  }
}
