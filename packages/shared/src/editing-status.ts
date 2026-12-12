/**
 * Why editing is off in a Decentraland session, as `POST /api/auth/platform` names it, so the HUD does not guess.
 * - `preview_unapproved`: a local preview with no live dashboard approval for this scene.
 * - `guest`: signed in as a guest (no wallet).
 * - `no_role`: the wallet has no role on the scene.
 * - `not_linked`: this place has no Virvi setup (no location, or none active).
 * - `linked_elsewhere`: this place is set up for a different scene.
 * - `deployment_unrecognised`: the running deployment is not the one Virvi recorded, or the realm is not official.
 * - `scene_deleted`: the scene is deleted.
 * - `directory_down`: Decentraland's directory did not answer; try again.
 */
export type EditingOffReason =
  | 'preview_unapproved' | 'guest' | 'no_role' | 'not_linked' | 'linked_elsewhere'
  | 'deployment_unrecognised' | 'scene_deleted' | 'directory_down'

/** The sign-in answer's `editing` field (sent only when the request names a scene). `preview` marks a local preview. */
export type EditingStatus =
  | { state: 'on'; role: 'host' | 'cohost' | 'editor' | 'viewer'; editAreas: unknown[] | null; preview?: { approvalId: string; expiresAt: string } }
  | { state: 'off'; reason: EditingOffReason; preview: boolean }
