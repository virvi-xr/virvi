/**
 * Pure Open Mic host/crew helpers for the Decentraland HUD tab (LIV-288).
 * Free of DCL SDK imports so unit tests run directly in Node.
 */
import {
  formatOpenMicCountdown,
  OPEN_MIC_CUES,
  type OpenMicConsoleSlot,
  type OpenMicConsoleSnapshot,
  type OpenMicCountdown,
} from '@virvixr/shared'

export const SESSION_STATUS_LABEL: Record<string, string> = {
  scheduled: 'Scheduled',
  soundcheck: 'Soundcheck',
  live: 'Live',
  ended: 'Ended',
  cancelled: 'Cancelled',
}

export const SLOT_STATUS_LABEL: Record<string, string> = {
  queued: 'Queued',
  waitlist: 'Waitlist',
  on_deck: 'On Deck',
  live: 'LIVE',
  completed: 'Done',
  skipped: 'Skipped',
  cancelled: 'Cancelled',
}

export const INGEST_LABEL: Record<string, string> = {
  offline: 'OFF',
  testing: 'TEST',
  live: 'LIVE',
}

/** Compact cue button labels that fit cleanly on a 3-column DCL HUD grid. */
export const COMPACT_CUE_LABELS: Record<string, string> = {
  audio_good: 'Audio OK',
  mic_hot: 'Mic Hot',
  audio_low: 'Audio Low',
  up_next: 'Up Next',
  two_min_left: '2m Left',
  wrap_up: 'Wrap Up',
}

export const HUD_CUES = OPEN_MIC_CUES.map((c) => ({
  code: c.code,
  label: COMPACT_CUE_LABELS[c.code] ?? c.label,
  severity: c.severity,
}))

export interface OpenMicSessionSummary {
  id: string
  title: string
  status: string
  startsAt: string
  endsAt: string
  queuedCount: number
  waitlistCount: number
}

/** Picks the best session to open by default: live → soundcheck → earliest upcoming scheduled → newest ended. */
export function pickActiveOpenMicSession(sessions: readonly OpenMicSessionSummary[]): OpenMicSessionSummary | null {
  if (!sessions.length) return null
  return (
    sessions.find((s) => s.status === 'live') ??
    sessions.find((s) => s.status === 'soundcheck') ??
    sessions.find((s) => s.status === 'scheduled') ??
    sessions[0] ??
    null
  )
}

/** Computes a reordered slot ID list by moving `slotId` one spot up (`-1`) or down (`+1`) among active lineup slots. */
export function moveSlotInLineup(slots: readonly OpenMicConsoleSlot[], slotId: string, delta: -1 | 1): string[] | null {
  const movable = slots.filter((s) => s.status === 'queued' || s.status === 'on_deck' || s.status === 'waitlist')
  const idx = movable.findIndex((s) => s.id === slotId)
  if (idx < 0) return null
  const next = idx + delta
  if (next < 0 || next >= movable.length) return null
  const copy = movable.map((s) => s.id)
  const tmp = copy[idx]
  copy[idx] = copy[next]
  copy[next] = tmp
  return copy
}

/** Computes server clock offset (`serverNow - localNow`) so countdowns stay aligned across devices. */
export function serverClockOffset(serverNowIso: string | null | undefined, localNowMs: number): number {
  if (!serverNowIso) return 0
  const parsed = Date.parse(serverNowIso)
  return Number.isNaN(parsed) ? 0 : parsed - localNowMs
}

/** Live countdown for the currently live slot on stage (or null when no set is live). */
export function consoleLiveCountdown(
  consoleData: OpenMicConsoleSnapshot | null,
  clockOffsetMs: number,
  localNowMs: number,
): { slot: OpenMicConsoleSlot; countdown: OpenMicCountdown } | null {
  if (!consoleData) return null
  const live = consoleData.slots.find((s) => s.status === 'live')
  if (!live) return null
  const cd = formatOpenMicCountdown(live.liveEndsAt, live.pausedRemainingSeconds, localNowMs + clockOffsetMs)
  if (!cd) return null
  return { slot: live, countdown: cd }
}

/** Friendly error text for crew HUD Open Mic actions. */
export function openMicHostError(err: unknown, opts: { connected: boolean }): string {
  if (!opts.connected) return 'Disconnected from Virvi — try again once reconnected.'
  const msg = (err as { body?: { message?: string }; message?: string } | null)?.body?.message
    ?? (err as { message?: string } | null)?.message
    ?? ''
  if (/403|forbidden|crew_required/i.test(msg)) return 'Stage crew or host permission is required.'
  if (/401|unauthorized|expired/i.test(msg)) return 'Session expired — re-open the HUD to sign in again.'
  return msg ? msg.slice(0, 120) : 'Open Mic action failed. Try refreshing.'
}
