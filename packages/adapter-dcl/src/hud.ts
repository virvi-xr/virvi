/**
 * Standalone Decentraland HUD subpath (`@virvixr/adapter-dcl/hud`, LIV-192).
 * Keeps the smart wearable bundle slim by exposing the HUD renderer, remote transform
 * helpers, and wearable hand-off state machine without pulling in `DclAdapter` or analytics.
 */
export {
  DclHUDRenderer,
  setHUDActionHandler,
  setSceneActionHandler,
  type DclHUDInitOptions,
  type HUDLayoutItem,
  type HUDMediaItem,
  type UploadViewState,
} from './DclHUDRenderer.js'
export {
  applyInstanceTransformInput,
  formatAxisValue,
  MIN_REMOTE_SCALE,
  MAX_REMOTE_COORD,
  nudgeInstanceTransform,
  REMOTE_NUDGE_STEPS,
  type RemoteInstanceTransform,
  type TransformAxis,
  type TransformField,
  type Vec3,
} from './hud/remote-transform.js'
export {
  decideHud,
  parcelOf,
  standingIn,
  type HudDecision,
  type HudDecisionReason,
  type WearableLocation,
} from './hud/wearable-handoff.js'
