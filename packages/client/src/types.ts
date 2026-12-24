import type { EditingStatus } from '@virvixr/shared'

export interface AuthResponse {
  accessToken: string
  refreshToken: string | null
  user: { id: string; email?: string; displayName?: string; role: string }
  /** Present for in-world sign-ins: the scene (and location) the server bound this scene pass to. */
  scene?: { sceneId: string | null; locationId: string | null; worldPart?: import('@virvixr/shared').WorldPartBinding }
  /** Present when the request named a scene: whether editing is on in this session and, if not, why. */
  editing?: EditingStatus
}

export interface MediaAsset {
  id: string
  url: string
  contentType: string
  sizeBytes: number
}
