/**
 * Pure state machine for the Decentraland in-world Open Mic visitor & performer card (LIV-288).
 * Free of DCL SDK imports so unit tests run directly in Node.
 */
import type { OpenMicBackstageSnapshot, PublicOpenMicSnapshot } from '@virvixr/shared'

export type OpenMicCardView = 'summary' | 'signup' | 'backstage'

export interface OpenMicCardState {
  guest: boolean
  openMic: PublicOpenMicSnapshot | null
  backstage: OpenMicBackstageSnapshot | null
  clockOffsetMs: number
  collapsed: boolean
  view: OpenMicCardView
  busy: boolean
  note: string | null
  noteError: boolean
  // Inline sign-up draft
  stageName: string
  setTitle: string
  requestedMinutes: number
  // Performer backstage chat draft
  replyDraft: string
  // Public base URL for opening full OBS/backstage page in browser
  publicBaseUrl: string
}

export type OpenMicCardEvent =
  | { type: 'snapshot'; openMic: PublicOpenMicSnapshot | null; nowMs: number }
  | { type: 'backstage'; backstage: OpenMicBackstageSnapshot | null; nowMs: number }
  | { type: 'toggle_collapse' }
  | { type: 'set_view'; view: OpenMicCardView }
  | { type: 'draft_stage_name'; value: string }
  | { type: 'draft_set_title'; value: string }
  | { type: 'step_minutes'; delta: number }
  | { type: 'draft_reply'; value: string }
  | { type: 'busy'; busy: boolean }
  | { type: 'note'; text: string | null; error?: boolean }

export function initialOpenMicCard(opts: { guest: boolean; defaultStageName?: string; publicBaseUrl?: string }): OpenMicCardState {
  return {
    guest: opts.guest,
    openMic: null,
    backstage: null,
    clockOffsetMs: 0,
    collapsed: false,
    view: 'summary',
    busy: false,
    note: null,
    noteError: false,
    stageName: (opts.defaultStageName ?? '').trim().slice(0, 80),
    setTitle: '',
    requestedMinutes: 10,
    replyDraft: '',
    publicBaseUrl: (opts.publicBaseUrl || 'https://virvi.io').replace(/\/+$/, ''),
  }
}

export function openMicCardVisible(state: OpenMicCardState): boolean {
  if (!state.openMic) return false
  const st = state.openMic.session.status
  return st === 'live' || st === 'soundcheck' || (st === 'scheduled' && state.openMic.session.signupOpen)
}

export function clampMinutes(val: number, openMic: PublicOpenMicSnapshot | null): number {
  const min = openMic?.session.minSetMinutes ?? 3
  const max = openMic?.session.maxSetMinutes ?? 15
  return Math.max(min, Math.min(max, Math.round(val)))
}

export function openMicCardReducer(state: OpenMicCardState, event: OpenMicCardEvent): OpenMicCardState {
  switch (event.type) {
    case 'snapshot': {
      const next = event.openMic
      const serverMs = next?.serverNow ? Date.parse(next.serverNow) : NaN
      const clockOffsetMs = Number.isNaN(serverMs) ? state.clockOffsetMs : serverMs - event.nowMs
      const sessionChanged = next?.session.id !== state.openMic?.session.id
      const requestedMinutes = sessionChanged && next
        ? clampMinutes(next.session.defaultSetMinutes, next)
        : clampMinutes(state.requestedMinutes, next)
      return {
        ...state,
        openMic: next,
        clockOffsetMs,
        requestedMinutes,
        backstage: sessionChanged ? null : state.backstage,
        view: sessionChanged ? 'summary' : state.view,
        note: sessionChanged ? null : state.note,
      }
    }
    case 'backstage': {
      const serverMs = event.backstage?.serverNow ? Date.parse(event.backstage.serverNow) : NaN
      const clockOffsetMs = Number.isNaN(serverMs) ? state.clockOffsetMs : serverMs - event.nowMs
      const hasSlot = Boolean(event.backstage?.mySlot)
      const nextView: OpenMicCardView =
        hasSlot && state.view === 'signup'
          ? 'backstage'
          : !hasSlot && state.view === 'backstage'
            ? 'summary'
            : state.view
      return {
        ...state,
        backstage: event.backstage,
        clockOffsetMs,
        view: nextView,
      }
    }
    case 'toggle_collapse':
      return { ...state, collapsed: !state.collapsed }
    case 'set_view':
      return { ...state, view: event.view, note: null, noteError: false }
    case 'draft_stage_name':
      return { ...state, stageName: event.value.slice(0, 80) }
    case 'draft_set_title':
      return { ...state, setTitle: event.value.slice(0, 120) }
    case 'step_minutes':
      return { ...state, requestedMinutes: clampMinutes(state.requestedMinutes + event.delta, state.openMic) }
    case 'draft_reply':
      return { ...state, replyDraft: event.value.slice(0, 400) }
    case 'busy':
      return { ...state, busy: event.busy }
    case 'note':
      return { ...state, note: event.text, noteError: Boolean(event.error) }
    default:
      return state
  }
}

export function openMicPublicPageUrl(state: OpenMicCardState): string | null {
  const id = state.openMic?.session.id
  return id ? `${state.publicBaseUrl}/open-mic/${encodeURIComponent(id)}` : null
}
