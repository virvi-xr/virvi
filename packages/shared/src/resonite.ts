/** Shared vocabulary for Resonite worlds & ProtoFlux connector (LIV-210). */

export const RESONITE_CONNECTOR_VERSION = '1.0.0'

export const RESONITE_WORLD_KEY_PREFIX = 'virvi_res_'

export interface ResoniteWorldSummary {
  id: string
  sceneId: string
  name: string
  keyPrefix: string
  lastSeenAt: string | null
  appVersion: string | null
  createdAt: string
}

export interface ResoniteBeat {
  id: string
  name: string
  imageUrl: string | null
  minPresentSeconds: number
  endsAt: string
  code: string
  claimUrl: string
  qrUrl: string
  refreshInMs: number
}

export interface ResoniteWorldState {
  connectorVersion: string
  world: { id: string; name: string }
  scene: { id: string; name: string; activePresetId: string | null }
  beat: ResoniteBeat | null
  videos: Array<{ id: string; name: string; enabled: boolean; isLive: boolean; src: string }>
  images: Array<{ id: string; name: string; enabled: boolean; src: string }>
  models: Array<{ id: string; name: string; enabled: boolean; src: string }>
}
