import type { RemoteSceneRow } from '@virvixr/shared'

/**
 * Pure smart wearable hand-off rules (LIV-192, Spec §3 & §7):
 *
 * - Inside one of your scenes with its own in-scene HUD active (`hudActive === true`):
 *   hide the wearable's management HUD so there are never two HUDs fighting (My Scenes panel stays).
 * - Inside one of your scenes whose in-scene HUD is NOT active (`hudActive === false`, e.g. older SDK
 *   or HUD still connecting): keep the wearable HUD open for that scene (zero-gap hand-off).
 * - Outside your scenes: show the wearable HUD for the scene the user picked, unless their role is `viewer`.
 */

export interface WearableLocation {
  /** Player's current parcel in "x,y" format (Genesis City global coordinates / 16). */
  parcel: string
  realm: {
    isWorld: boolean
    worldName: string | null
  }
}

export type HudDecisionReason = 'in-scene-hud' | 'outside' | 'no-hud-here' | 'viewer' | 'none'

export interface HudDecision {
  showHud: boolean
  sceneId: string | null
  reason: HudDecisionReason
}

/** Convert Decentraland global coordinates (meters from 0,0) into parcel string `"x,z"`. */
export function parcelOf(globalX: number, globalZ: number): string {
  return `${Math.floor(globalX / 16)},${Math.floor(globalZ / 16)}`
}

/** Return the scene the player is currently standing in, or null. */
export function standingIn(rows: readonly RemoteSceneRow[], where: WearableLocation): RemoteSceneRow | null {
  if (where.realm.isWorld) {
    const world = where.realm.worldName?.trim().toLowerCase()
    if (!world) return null
    return rows.find((r) => typeof r.world === 'string' && r.world.trim().toLowerCase() === world) ?? null
  }
  return rows.find((r) => !r.world && r.parcels.length > 0 && r.parcels.includes(where.parcel)) ?? null
}

/** Decide whether the wearable should show its remote management HUD and for which scene. */
export function decideHud(
  rows: readonly RemoteSceneRow[],
  where: WearableLocation,
  pickedSceneId: string | null,
): HudDecision {
  const here = standingIn(rows, where)
  if (here) {
    if (here.role === 'viewer') {
      return { showHud: false, sceneId: null, reason: 'viewer' }
    }
    if (here.hudActive) {
      return { showHud: false, sceneId: null, reason: 'in-scene-hud' }
    }
    return { showHud: true, sceneId: here.sceneId, reason: 'no-hud-here' }
  }

  if (!pickedSceneId) {
    return { showHud: false, sceneId: null, reason: 'none' }
  }

  const picked = rows.find((r) => r.sceneId === pickedSceneId)
  if (!picked) {
    return { showHud: false, sceneId: null, reason: 'none' }
  }
  if (picked.role === 'viewer') {
    return { showHud: false, sceneId: null, reason: 'viewer' }
  }
  return { showHud: true, sceneId: picked.sceneId, reason: 'outside' }
}
