import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import type { EditingOffReason, EditingStatus } from '@virvixr/shared'
import {
  hudPlan,
  offPanel,
  editingOffLine,
  previewRefused,
  syncUrlFor,
  sceneIdSetup,
  passEnded,
  PREVIEW_POLL_MS,
  PREVIEW_POLL_FOR_MS,
} from '../src/editing-off.js'

const on = (extra: Partial<Extract<EditingStatus, { state: 'on' }>> = {}): EditingStatus => ({ state: 'on', role: 'host', editAreas: null, ...extra })
const off = (reason: EditingOffReason, preview = false): EditingStatus => ({ state: 'off', reason, preview })

describe('hudPlan', () => {
  it('no editing status from the server (older server): legacy, today\'s behaviour', () => {
    expect(hudPlan(null, false)).toEqual({ hud: 'legacy', panel: null, hideRoles: false })
    expect(hudPlan(null, true)).toEqual({ hud: 'legacy', panel: null, hideRoles: false })
  })

  it('editing on: the full HUD; roles kept for a deployed member', () => {
    expect(hudPlan(on(), true)).toEqual({ hud: 'full', panel: null, hideRoles: false })
  })

  it('editing on through a preview approval: the full HUD with roles (and the rest a preview pass may not use) hidden', () => {
    expect(hudPlan(on({ preview: { approvalId: 'a1', expiresAt: '2026-12-13T00:00:00Z' } }), true)).toEqual({ hud: 'full', panel: null, hideRoles: true })
  })

  it('editing on but the pass is not bound to this scene (inconsistent answer): falls back to legacy', () => {
    expect(hudPlan(on(), false).hud).toBe('legacy')
  })

  it('no role at a deployed place: no HUD', () => {
    expect(hudPlan(off('no_role', false), false)).toEqual({ hud: 'none', panel: null, hideRoles: false })
  })

  it('a guest at a deployed place: no HUD (spec: "a wallet with no role, or a guest")', () => {
    expect(hudPlan(off('guest', false), false).hud).toBe('none')
  })

  it('a guest in preview: the panel, no button', () => {
    expect(hudPlan(off('guest', true), false)).toEqual({ hud: 'off-panel', panel: offPanel('guest', false), hideRoles: false })
  })

  it('no role in preview: still the panel (the HUD always shows in preview so the owner can ask)', () => {
    expect(hudPlan(off('no_role', true), false).hud).toBe('off-panel')
  })

  it('every other off reason: the panel for that reason', () => {
    for (const r of ['preview_unapproved', 'not_linked', 'linked_elsewhere', 'deployment_unrecognised', 'scene_deleted', 'directory_down'] as const) {
      const preview = r === 'preview_unapproved'
      expect(hudPlan(off(r, preview), false)).toEqual({ hud: 'off-panel', panel: offPanel(r, false), hideRoles: false })
    }
  })
})

describe('offPanel copy (verbatim from the spec)', () => {
  it('preview_unapproved', () => {
    expect(offPanel('preview_unapproved', false)).toEqual({
      heading: 'Editing is off in this preview',
      body: "This is a local preview, so Virvi can't tell it's your scene. Allow it from your dashboard to edit here for 24 hours.",
      button: { label: 'Allow editing', action: 'preview_allow' },
    })
  })

  it('preview_unapproved while waiting for the approval', () => {
    expect(offPanel('preview_unapproved', true)).toEqual({
      heading: 'Waiting for your approval',
      body: 'Approve this preview in the page that just opened.',
      button: { label: 'Open the page again', action: 'preview_reopen' },
    })
  })

  it('not_linked', () => {
    expect(offPanel('not_linked', false)).toEqual({
      heading: 'Editing is off here',
      body: "This place isn't linked to the scene in Virvi yet. Link it on the Sync & Worlds page of your dashboard, then come back.",
      button: { label: 'Open Sync & Worlds', action: 'open_sync' },
    })
  })

  it('linked_elsewhere', () => {
    expect(offPanel('linked_elsewhere', false)).toEqual({
      heading: 'Editing is off here',
      body: 'This place is linked to a different Virvi scene. Link it to this one on the Sync & Worlds page of your dashboard.',
      button: { label: 'Open Sync & Worlds', action: 'open_sync' },
    })
  })

  it('deployment_unrecognised', () => {
    expect(offPanel('deployment_unrecognised', false)).toEqual({
      heading: 'Editing is off here',
      body: "This isn't the version Virvi last saw published here. Publish it again from Virvi, or redeploy.",
      button: { label: 'Open Sync & Worlds', action: 'open_sync' },
    })
  })

  it('scene_deleted', () => {
    expect(offPanel('scene_deleted', false)).toEqual({
      heading: 'Editing is off here',
      body: 'This Virvi scene was deleted. Restore it from your dashboard to edit.',
      button: null,
    })
  })

  it('directory_down', () => {
    expect(offPanel('directory_down', false)).toEqual({
      heading: 'Editing is off here',
      body: "Decentraland's servers aren't answering, so Virvi can't check this place yet.",
      button: { label: 'Check again', action: 'editing_recheck' },
    })
  })

  it('guest', () => {
    expect(offPanel('guest', false)).toEqual({
      heading: 'Editing is off in this preview',
      body: 'Sign in to Decentraland with your wallet to edit here.',
      button: null,
    })
  })

  it('no_role (only reaches a panel in preview) offers the same approval: "Allow editing" is for every signed-in wallet in preview', () => {
    expect(offPanel('no_role', false)).toEqual(offPanel('preview_unapproved', false))
    expect(offPanel('no_role', true)).toEqual(offPanel('preview_unapproved', true))
  })

  it('no panel button uses open_publish (the placed-model button that opens a World publish link)', () => {
    const reasons: EditingOffReason[] = ['preview_unapproved', 'guest', 'no_role', 'not_linked', 'linked_elsewhere', 'deployment_unrecognised', 'scene_deleted', 'directory_down']
    for (const r of reasons) for (const w of [false, true]) expect(offPanel(r, w).button?.action).not.toBe('open_publish')
  })

  it('waiting only changes the preview_unapproved panel', () => {
    expect(offPanel('not_linked', true)).toEqual(offPanel('not_linked', false))
  })

  it('no panel ever tells an owner they lack a role', () => {
    const reasons: EditingOffReason[] = ['preview_unapproved', 'guest', 'no_role', 'not_linked', 'linked_elsewhere', 'deployment_unrecognised', 'scene_deleted', 'directory_down']
    for (const r of reasons) for (const w of [false, true]) {
      const p = offPanel(r, w)
      const text = `${p.heading} ${p.body} ${p.button?.label ?? ''}`
      expect(text).not.toMatch(/Only the host/i)
      expect(text).not.toMatch(/co-host|editor|role/i)
    }
  })
})

describe('the console line and the dashboard link', () => {
  it('names the panel body and the developer fix', () => {
    expect(editingOffLine(offPanel('not_linked', false))).toBe(
      "[Virvi] Editing is off here: This place isn't linked to the scene in Virvi yet. Link it on the Sync & Worlds page of your dashboard, then come back. To edit in-world at a deployed place, link it on the Sync & Worlds page in Virvi and call createVirvi() without sceneId.",
    )
  })

  it('the Publish link is the scene\'s Sync & Worlds page, where a World or parcels are linked', () => {
    expect(syncUrlFor('https://virvi.io', 'a b')).toBe('https://virvi.io/sync?scene=a%20b')
  })
})

describe('preview pass limits', () => {
  it('refuses the actions whose routes a preview pass may not use', () => {
    for (const a of ['roles_refresh', 'roles_add', 'roles_remove', 'roles_transfer', 'raffle_refresh', 'raffle_open', 'presets_refresh', 'presets_activate', 'presets_create', 'presets_rename', 'presets_skip', 'presets_unskip', 'media_upload_open', 'media_upload_new', 'media_upload_computer', 'media_rename', 'media_dismiss']) {
      expect(previewRefused(a), a).toBe(true)
    }
  })

  it('keeps the actions a preview pass may use (scene, layout edits, library, streams, showings, Open Mic)', () => {
    for (const a of ['open_analytics', 'retry', 'layout_refresh', 'layout_toggle', 'layout_duplicate', 'layout_delete', 'layout_clear', 'layout_click', 'layout_frame', 'media_refresh', 'media_place', 'streams_refresh', 'streams_choose', 'streams_live', 'showings_open', 'showings_control', 'widget_set', 'open_mic_refresh', 'open_mic_go_live', 'edit_enter', 'edit_save', 'edit_duplicate', 'dcl_stream_open', 'media_upload_back']) {
      expect(previewRefused(a), a).toBe(false)
    }
  })

  it('an approval that ended shows as a re-sign that no longer binds the scene', () => {
    expect(passEnded(new Error('Re-sign did not bind the same scene'))).toBe(true)
    expect(passEnded(new Error('Re-sign returned a guest session'))).toBe(true)
    expect(passEnded(new Error('HTTP 503: {}'))).toBe(false)
    expect(passEnded('offline')).toBe(false)
  })

  it('polls every 5 seconds for 10 minutes', () => {
    expect(PREVIEW_POLL_MS).toBe(5_000)
    expect(PREVIEW_POLL_FOR_MS).toBe(600_000)
  })
})

describe('sceneIdSetup: what the sceneId branch does for each plan', () => {
  it('legacy: today\'s path (HUD, plain content connect, Stats only, the binding warning)', () => {
    expect(sceneIdSetup('legacy')).toEqual({ createHud: true, connectAsHud: false, handler: 'stats-only' })
  })
  it('full: HUD, HUD connect, the connected handler', () => {
    expect(sceneIdSetup('full')).toEqual({ createHud: true, connectAsHud: true, handler: 'connected' })
  })
  it('off-panel: HUD, HUD connect, the panel\'s handler', () => {
    expect(sceneIdSetup('off-panel')).toEqual({ createHud: true, connectAsHud: true, handler: 'off-panel' })
  })
  it('none: no HUD, content only', () => {
    expect(sceneIdSetup('none')).toEqual({ createHud: false, connectAsHud: false, handler: null })
  })
})

describe('sources', () => {
  const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8')

  it('the sceneId branch plans from the server\'s editing status and handles layout_refresh on the full path', () => {
    const s = src('index.ts')
    const branch = s.slice(s.indexOf('if (config?.sceneId) {'), s.indexOf('// No sceneId: ask the server'))
    expect(branch).toContain('hudPlan(virvi.editingStatus')
    expect(branch).toContain('startEditingPlan(configuredSceneId, plan)')
    // The full path goes through the connected handler (the lookup path's), which answers layout_refresh,
    // so Layout never sits on "Loading…"
    const plan = s.slice(s.indexOf('const startEditingPlan'), s.indexOf('if (config?.sceneId) {'))
    expect(plan).toMatch(/showFull: \(plan\) => \{[\s\S]*installConnectedHandler\(configuredSceneId, e\.role/)
    const handler = s.slice(s.indexOf('const installConnectedHandler'), s.indexOf('const startEditingPlan'))
    expect(handler).toContain("action === 'layout_refresh'")
    expect(handler).toContain('if (previewPass && previewRefused(action)) return')
    // The old "content only" line is gone from the new paths; it stays only for legacy
    expect(branch.match(/is not set up at this location, so it shows content only/g)?.length ?? 0).toBe(1)
  })

  it('SceneLayoutPanel (and every edit panel) is not reachable while editingOff is set', () => {
    const s = src('DclHUDRenderer.tsx')
    const lines = s.split('\n').filter((l) => /<(SceneLayoutPanel|AssetBrowserPanel|EventControlPanel|StreamControlPanel|WorldStatusPanel|RolesPanel|RafflePanel|OpenMicPanel|WidgetsPanel) \/>/.test(l))
    expect(lines.length).toBeGreaterThanOrEqual(9)
    for (const l of lines) expect(l, l.trim()).toContain('!state.editingOff &&')
    expect(s).toMatch(/state\.editingOff && <EditingOffPanel \/>/)
  })

  it('the tab bar shows only Alerts and Stats while editing is off', () => {
    const s = src('DclHUDRenderer.tsx')
    const nav = s.slice(s.indexOf('function NavBar()'), s.indexOf('function EditMessage()'))
    expect(nav).toContain('state.editingOff')
  })
})
