/**
 * Shared Open Mic types, constants, and 1-click stage cues (LIV-288).
 */

export const OPEN_MIC_FREQUENCIES = ['once', 'weekly', 'biweekly', 'monthly'] as const
export type OpenMicFrequency = (typeof OPEN_MIC_FREQUENCIES)[number]

export const OPEN_MIC_CONTROL_MODES = ['host_marshalled', 'self_service'] as const
export type OpenMicControlMode = (typeof OPEN_MIC_CONTROL_MODES)[number]

export const OPEN_MIC_SESSION_STATUSES = ['scheduled', 'soundcheck', 'live', 'ended', 'cancelled'] as const
export type OpenMicSessionStatus = (typeof OPEN_MIC_SESSION_STATUSES)[number]

export const OPEN_MIC_SLOT_STATUSES = [
  'queued',
  'waitlist',
  'on_deck',
  'live',
  'completed',
  'skipped',
  'cancelled',
] as const
export type OpenMicSlotStatus = (typeof OPEN_MIC_SLOT_STATUSES)[number]

export const OPEN_MIC_INGEST_STATUSES = ['offline', 'testing', 'live'] as const
export type OpenMicIngestStatus = (typeof OPEN_MIC_INGEST_STATUSES)[number]

export const OPEN_MIC_CREW_ROLES = ['host', 'cohost', 'sound', 'vj', 'lighting'] as const
export type OpenMicCrewRole = (typeof OPEN_MIC_CREW_ROLES)[number]

export interface OpenMicCueDef {
  code: string
  label: string
  body: string
  severity: 'info' | 'warning' | 'urgent'
}

export const OPEN_MIC_CUES: readonly OpenMicCueDef[] = [
  { code: 'audio_good', label: 'Audio looks good', body: 'Sound check looks good — audio and video are coming through cleanly.', severity: 'info' },
  { code: 'mic_hot', label: 'Mic is hot / turn down', body: 'Your audio level is running hot — please turn your gain down a touch.', severity: 'warning' },
  { code: 'audio_low', label: 'Audio is quiet / turn up', body: 'Your audio is a little quiet — please bring your gain up slightly.', severity: 'warning' },
  { code: 'up_next', label: "You're up next", body: "You're up next on stage — get ready to go live!", severity: 'info' },
  { code: 'two_min_left', label: '2 minutes left', body: '2 minutes left in your set.', severity: 'warning' },
  { code: 'wrap_up', label: 'Wrap up', body: 'Time to wrap up your set — we are transitioning to the next performer.', severity: 'urgent' },
] as const

export const DEFAULT_OPEN_MIC_CONFIG = {
  durationMinutes: 120,
  signupOpensHoursBefore: 24,
  signupClosesAtStart: false,
  maxSetMinutes: 15,
  minSetMinutes: 3,
  defaultSetMinutes: 10,
  bufferMinutes: 2,
  maxSlots: 20,
  requireApproval: false,
  maxConcurrentSoundchecks: 3,
  controlMode: 'host_marshalled' as OpenMicControlMode,
  autoAdvanceGraceSeconds: 60,
} as const

export function isOpenMicFrequency(v: unknown): v is OpenMicFrequency {
  return typeof v === 'string' && (OPEN_MIC_FREQUENCIES as readonly string[]).includes(v)
}

export function isOpenMicControlMode(v: unknown): v is OpenMicControlMode {
  return typeof v === 'string' && (OPEN_MIC_CONTROL_MODES as readonly string[]).includes(v)
}

export function isOpenMicSessionStatus(v: unknown): v is OpenMicSessionStatus {
  return typeof v === 'string' && (OPEN_MIC_SESSION_STATUSES as readonly string[]).includes(v)
}

export function isOpenMicSlotStatus(v: unknown): v is OpenMicSlotStatus {
  return typeof v === 'string' && (OPEN_MIC_SLOT_STATUSES as readonly string[]).includes(v)
}

export function findOpenMicCue(code: unknown): OpenMicCueDef | null {
  if (typeof code !== 'string') return null
  return OPEN_MIC_CUES.find((c) => c.code === code) ?? null
}

/** Public lineup slot summary (zero secrets) shared between web, DCL HUD, Hyperfy HUD, and room broadcasts. */
export interface PublicOpenMicSlot {
  id: string
  position: number
  stageName: string
  setTitle: string | null
  requestedMinutes: number
  status: OpenMicSlotStatus | string
  soundcheckPassed: boolean
  liveStartedAt: string | null
  liveEndsAt: string | null
  pausedRemainingSeconds: number | null
}

/** Public Open Mic session snapshot broadcast over `open_mic_changed` and returned by `/open-mic/active`. */
export interface PublicOpenMicSnapshot {
  session: {
    id: string
    seriesId: string
    sceneId: string
    title: string
    description: string | null
    status: OpenMicSessionStatus | string
    startsAt: string
    endsAt: string
    timezone: string
    maxSetMinutes: number
    minSetMinutes: number
    defaultSetMinutes: number
    maxSlots: number
    requireApproval: boolean
    controlMode: OpenMicControlMode
    autoAdvanceGraceSeconds: number
    signupOpen: boolean
    signupReason: string | null
  }
  liveSlot: PublicOpenMicSlot | null
  upNext: PublicOpenMicSlot | null
  lineup: PublicOpenMicSlot[]
  waitlistCount: number
  serverNow: string
}

export interface OpenMicConsoleSlot extends PublicOpenMicSlot {
  walletAddress: string | null
  approved: boolean
  ingestStatus: OpenMicIngestStatus | string
  hasStreamKey: boolean
  privatePreviewUrl: string | null
}

export interface OpenMicMessageView {
  id: string
  slotId: string | null
  senderName: string
  senderRole: string
  kind: 'chat' | 'cue' | string
  cueCode: string | null
  body: string
  createdAt: string
}

/** Crew console snapshot returned by GET /api/open-mic/sessions/:sessionId/console. */
export interface OpenMicConsoleSnapshot {
  crewRole: OpenMicCrewRole | string
  session: {
    id: string
    seriesId: string
    sceneId: string
    title: string
    status: OpenMicSessionStatus | string
    startsAt: string
    endsAt: string
    timezone: string
    maxSetMinutes: number
    minSetMinutes: number
    defaultSetMinutes: number
    maxSlots: number
    requireApproval: boolean
    controlMode?: OpenMicControlMode
    autoAdvanceGraceSeconds?: number
  }
  slots: OpenMicConsoleSlot[]
  messages: OpenMicMessageView[]
  activeIngests: number
  maxIngests: number
  rtmpIngestUrl: string
  serverNow: string
}

/** Performer backstage snapshot returned by GET /api/open-mic/sessions/:sessionId/backstage. */
export interface OpenMicBackstageSnapshot {
  session: {
    id: string
    title: string
    status: OpenMicSessionStatus | string
    startsAt: string
    endsAt: string
    controlMode?: OpenMicControlMode
    autoAdvanceGraceSeconds?: number
  }
  mySlot: {
    id: string
    position: number
    stageName: string
    setTitle: string | null
    requestedMinutes: number
    status: OpenMicSlotStatus | string
    approved: boolean
    soundcheckPassed: boolean
    ingestStatus: OpenMicIngestStatus | string
    liveStartedAt: string | null
    liveEndsAt: string | null
    pausedRemainingSeconds: number | null
    canSelfStart?: boolean
    canSelfEnd?: boolean
    selfStartBlockedReason?: string | null
  } | null
  streamKey: string | null
  rtmpIngestUrl: string | null
  privatePreviewUrl: string | null
  soundcheckOpen: boolean
  liveSlot: PublicOpenMicSlot | null
  messages: OpenMicMessageView[]
  serverNow: string
}

export interface OpenMicCountdown {
  remainingSeconds: number
  label: string
  paused: boolean
  urgency: 'normal' | 'warning' | 'urgent' | 'overtime'
}

const ISO_UTC_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:Z|([+-])(\d{2}):(\d{2}))$/

/** Pure ISO-8601 timestamp parser (no `Date.parse`, safe in Hyperfy's SES sandbox). */
function parseOpenMicIsoMs(iso: string): number {
  const m = ISO_UTC_RE.exec(iso.trim())
  if (!m) return NaN
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  const h = Number(m[4])
  const mi = Number(m[5])
  const sec = Number(m[6])
  const ms = m[7] ? Number(m[7].slice(0, 3).padEnd(3, '0')) : 0
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || sec > 59) return NaN
  const yy = mo <= 2 ? y - 1 : y
  const era = Math.floor(yy / 400)
  const yoe = yy - era * 400
  const doy = Math.floor((153 * (mo + (mo > 2 ? -3 : 9)) + 2) / 5) + d - 1
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy
  const days = era * 146_097 + doe - 719_468
  let total = days * 86_400_000 + ((h * 60 + mi) * 60 + sec) * 1000 + ms
  if (m[8]) {
    const sign = m[8] === '+' ? 1 : -1
    total -= sign * (Number(m[9]) * 60 + Number(m[10])) * 60_000
  }
  return total
}

/** Computes a live MM:SS countdown and urgency level from a slot's `liveEndsAt` and `pausedRemainingSeconds`. */
export function formatOpenMicCountdown(
  liveEndsAt: string | null | undefined,
  pausedRemainingSeconds: number | null | undefined,
  nowMs: number,
): OpenMicCountdown | null {
  if (typeof pausedRemainingSeconds === 'number' && Number.isFinite(pausedRemainingSeconds)) {
    const secs = Math.max(0, Math.round(pausedRemainingSeconds))
    const mm = String(Math.floor(secs / 60)).padStart(2, '0')
    const ss = String(secs % 60).padStart(2, '0')
    return {
      remainingSeconds: secs,
      label: `${mm}:${ss} PAUSED`,
      paused: true,
      urgency: secs <= 30 ? 'urgent' : secs <= 120 ? 'warning' : 'normal',
    }
  }
  if (!liveEndsAt) return null
  const endMs = parseOpenMicIsoMs(liveEndsAt)
  if (Number.isNaN(endMs)) return null
  const raw = Math.ceil((endMs - nowMs) / 1000)
  const overtime = raw < 0
  const abs = Math.abs(raw)
  const mm = String(Math.floor(abs / 60)).padStart(2, '0')
  const ss = String(abs % 60).padStart(2, '0')
  return {
    remainingSeconds: raw,
    label: overtime ? `+${mm}:${ss} OVER` : `${mm}:${ss}`,
    paused: false,
    urgency: overtime ? 'overtime' : raw <= 30 ? 'urgent' : raw <= 120 ? 'warning' : 'normal',
  }
}
