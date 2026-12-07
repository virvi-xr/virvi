/**
 * Shared Open Mic types, constants, and 1-click stage cues (LIV-288).
 */

export const OPEN_MIC_FREQUENCIES = ['once', 'weekly', 'biweekly', 'monthly'] as const
export type OpenMicFrequency = (typeof OPEN_MIC_FREQUENCIES)[number]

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
} as const

export function isOpenMicFrequency(v: unknown): v is OpenMicFrequency {
  return typeof v === 'string' && (OPEN_MIC_FREQUENCIES as readonly string[]).includes(v)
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
