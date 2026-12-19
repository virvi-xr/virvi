import { API_URL } from './config'

export interface ContinuityLinks {
  continuity: string
  exportSettings: string
  exportGuide: string
  selfHostGuide: string
  recoveryDrill: string
  statusPage: string
  adminPage: string
  repository: string
  recoverReleases: string
}

export interface PublicContinuityStatus {
  enabled: boolean
  state: 'disabled' | 'ok' | 'warning'
  warningActive: boolean
  lastCheckInAt: string
  daysSinceCheckIn: number
  warningAfterDays: number
  warningTriggeredAt: string | null
  links: ContinuityLinks
  checkedAt: string
}

export interface AdminContinuityStatus {
  enabled: boolean
  state: 'disabled' | 'ok' | 'reminder_due' | 'warning'
  warningActive: boolean
  lastCheckInAt: string
  lastCheckInById: string | null
  lastCheckInByName: string | null
  lastCheckInMethod: string
  lastCheckInNote: string | null
  reminderDays: number
  warningDays: number
  daysSinceCheckIn: number
  daysUntilWarning: number
  nextReminderAt: string
  warningAt: string
  lastAdminReminderAt: string | null
  reminderCount: number
  warningTriggeredAt: string | null
  userWarningEmailsSentAt: string | null
  discordAlertSentAt: string | null
  hudAlertSentAt: string | null
  channels: {
    smtpConfigured: boolean
    discordConfigured: boolean
    inWorldHudEnabled: boolean
  }
  links: ContinuityLinks
  checkedAt: string
}

export function shouldShowContinuityWarning(status: PublicContinuityStatus | null | undefined): boolean {
  return Boolean(status && status.enabled && status.warningActive)
}

export function formatCheckInMethod(method: string): string {
  switch (method) {
    case 'login_email':
      return 'Fresh email sign-in'
    case 'login_oauth':
      return 'Fresh OAuth sign-in'
    case 'login_passkey':
      return 'Fresh passkey sign-in'
    case 'login_wallet':
      return 'Fresh wallet sign-in'
    case 'login_handoff':
      return 'Fresh sign-in'
    case 'manual':
      return 'Manual admin check-in'
    case 'bootstrap':
      return 'Initial setup'
    default:
      return method
  }
}

export async function fetchPublicContinuityStatus(
  fetchImpl: typeof fetch = fetch,
  apiUrl = API_URL,
): Promise<PublicContinuityStatus | null> {
  try {
    const res = await fetchImpl(`${apiUrl}/api/continuity/status`, { cache: 'no-store' })
    if (!res.ok) return null
    return (await res.json()) as PublicContinuityStatus
  } catch {
    return null
  }
}
