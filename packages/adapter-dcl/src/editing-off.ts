import type { EditingOffReason, EditingStatus } from '@virvixr/shared'

/**
 * The HUD's `sceneId` path: what to show, decided from the server's editing status at sign-in (so the HUD never
 * guesses), and the "Editing is off" panel's copy. Pure, so it is tested without the Decentraland engine.
 * The in-world panel is English only (the HUD has no Spanish catalog).
 */

export type OffPanelAction = 'preview_allow' | 'preview_reopen' | 'open_sync' | 'editing_recheck'
export type OffPanel = { heading: string; body: string; button: { label: string; action: OffPanelAction } | null }
export type HudKind = 'full' | 'off-panel' | 'none' | 'legacy'
export type HudPlan = { hud: HudKind; panel: OffPanel | null; hideRoles: boolean }

const OFF_HERE = 'Editing is off here'
const OFF_PREVIEW = 'Editing is off in this preview'
// Its own action id: the connected handler's `open_publish` opens a placed model's World publish link instead
const SYNC = { label: 'Open Sync & Worlds', action: 'open_sync' } as const

const PANELS: Record<Exclude<EditingOffReason, 'no_role'>, OffPanel> = {
  preview_unapproved: {
    heading: OFF_PREVIEW,
    body: "This is a local preview, so Virvi can't tell it's your scene. Allow it from your dashboard to edit here for 24 hours.",
    button: { label: 'Allow editing', action: 'preview_allow' },
  },
  not_linked: {
    heading: OFF_HERE,
    body: "This place isn't linked to the scene in Virvi yet. Link it on the Sync & Worlds page of your dashboard, then come back.",
    button: SYNC,
  },
  linked_elsewhere: {
    heading: OFF_HERE,
    body: "This place is linked to a different Virvi scene. Link it to this one on the Sync & Worlds page of your dashboard.",
    button: SYNC,
  },
  deployment_unrecognised: {
    heading: OFF_HERE,
    body: "This isn't the version Virvi last saw published here. Publish it again from Virvi, or redeploy.",
    button: SYNC,
  },
  scene_deleted: {
    heading: OFF_HERE,
    body: 'This Virvi scene was deleted. Restore it from your dashboard to edit.',
    button: null,
  },
  directory_down: {
    heading: OFF_HERE,
    body: "Decentraland's servers aren't answering, so Virvi can't check this place yet.",
    button: { label: 'Check again', action: 'editing_recheck' },
  },
  guest: {
    heading: OFF_PREVIEW,
    body: 'Sign in to Decentraland with your wallet to edit here.',
    button: null,
  },
}

const WAITING: OffPanel = {
  heading: 'Waiting for your approval',
  body: 'Approve this preview in the page that just opened.',
  button: { label: 'Open the page again', action: 'preview_reopen' },
}

/**
 * The panel for a reason. `waiting`: an approval was asked for and the page opened (preview only).
 * `no_role` only reaches a panel in preview, where "Allow editing" is offered to every signed-in wallet
 * (an owner who signed up by email may not have linked this wallet yet; the approval page deals with that).
 */
export function offPanel(reason: EditingOffReason, waiting: boolean): OffPanel {
  const r = reason === 'no_role' ? 'preview_unapproved' : reason
  if (r === 'preview_unapproved' && waiting) return { ...WAITING, button: { ...WAITING.button! } }
  const p = PANELS[r]
  return { ...p, button: p.button ? { ...p.button } : null }
}

/**
 * What the `sceneId` path shows this wallet.
 * - no status (an older server): `legacy`, today's behaviour, unchanged.
 * - on: the full HUD; a preview pass hides Roles and the rest a preview pass may not use.
 *   On, but the pass is not for this scene (an answer that contradicts itself): `legacy` too.
 * - off for a wallet with no role, or a guest, at a deployed place: no HUD (as on the location-lookup path).
 * - any other off: the panel. In preview the HUD always shows for the panel, so the owner can ask for approval.
 */
export function hudPlan(editing: EditingStatus | null, bound: boolean): HudPlan {
  if (!editing) return { hud: 'legacy', panel: null, hideRoles: false }
  if (editing.state === 'on') {
    if (!bound) return { hud: 'legacy', panel: null, hideRoles: false }
    return { hud: 'full', panel: null, hideRoles: !!editing.preview }
  }
  if (!editing.preview && (editing.reason === 'no_role' || editing.reason === 'guest')) return { hud: 'none', panel: null, hideRoles: false }
  return { hud: 'off-panel', panel: offPanel(editing.reason, false), hideRoles: false }
}

/** The console line (and the developer's fix) while the panel shows. */
export function editingOffLine(panel: OffPanel): string {
  return `[Virvi] Editing is off here: ${panel.body} To edit in-world at a deployed place, link it on the Sync & Worlds page in Virvi and call createVirvi() without sceneId.`
}

/** "Open Sync & Worlds": the dashboard page where a scene's World or parcels are linked (Sync & Worlds, `/sync?scene=`). */
export function syncUrlFor(dashboardOrigin: string, sceneId: string): string {
  return `${dashboardOrigin}/sync?scene=${encodeURIComponent(sceneId)}`
}

/**
 * HUD actions whose routes refuse a preview pass (it opens only the routes a Hyperfy HUD pass opens: the scene,
 * layout edits, library reads and adds, streams, showings, Open Mic). Hidden in the HUD and ignored if they arrive.
 * - roles_*: /api/scenes/:id/roles, /transfer-host
 * - raffle_*: /api/scenes/:id/raffles, /api/raffles/:id/*
 * - presets_*: /api/presets/:id/activate, PATCH /api/presets/:id, POST /api/scenes/:id/presets, /api/preset-schedules/*
 * - media_upload_open / _new / _computer: POST /api/upload-tokens (the link it opens comes from that token)
 * - media_rename, media_dismiss: PATCH / DELETE /api/scenes/:id/library/:id
 * The dashboard hand-off (POST /api/auth/handoff) is not an action: Stats and the Open Mic web link open the plain link.
 */
export function previewRefused(action: string): boolean {
  if (action === 'media_upload_back') return false
  return (
    action.startsWith('roles_') ||
    action.startsWith('raffle_') ||
    action.startsWith('presets_') ||
    action.startsWith('media_upload_') ||
    action === 'media_rename' ||
    action === 'media_dismiss'
  )
}

/**
 * True when re-signing a pass got an answer that no longer binds the scene: what the 401 `preview_approval_ended`
 * retry (and a timed renewal) meets once an approval is revoked, expires or its approver loses access.
 * (Messages from @virvixr/client's authenticateWithPlatform with keepSceneId / signedOnly.)
 */
export function passEnded(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : ''
  return msg === 'Re-sign did not bind the same scene' || msg === 'Re-sign returned a guest session'
}

/** While the waiting panel is open: sign in again this often, for this long (the approval code lives 10 minutes). */
export const PREVIEW_POLL_MS = 5_000
export const PREVIEW_POLL_FOR_MS = 10 * 60_000

/**
 * The `sceneId` branch's steps for a plan.
 * - createHud: whether this wallet gets a HUD at all.
 * - connectAsHud: join the room as a HUD client (`hud: true`), so a changed binding reconnects the same way.
 * - handler: which scene-action handler: the connected one (the lookup path's), the panel's, today's Stats-only, or none.
 */
export function sceneIdSetup(hud: HudKind): { createHud: boolean; connectAsHud: boolean; handler: 'connected' | 'off-panel' | 'stats-only' | null } {
  if (hud === 'legacy') return { createHud: true, connectAsHud: false, handler: 'stats-only' }
  if (hud === 'full') return { createHud: true, connectAsHud: true, handler: 'connected' }
  if (hud === 'off-panel') return { createHud: true, connectAsHud: true, handler: 'off-panel' }
  return { createHud: false, connectAsHud: false, handler: null }
}
