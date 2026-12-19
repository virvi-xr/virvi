/**
 * Pure evaluation and message-building helpers for the Operator Continuity Check-in
 * ("dead man's switch"). Kept DB-free so threshold logic, reminder cadence, and
 * formatted notices are exhaustively unit-testable without Postgres.
 */

export const DAY_MS = 24 * 60 * 60 * 1000

export const DEFAULT_REMINDER_DAYS = 7
export const DEFAULT_WARNING_DAYS = 30
export const MIN_REMINDER_DAYS = 1
export const MAX_REMINDER_DAYS = 60
export const MIN_WARNING_DAYS = 7
export const MAX_WARNING_DAYS = 365
export const FINAL_URGENT_REMINDER_HOURS = 48

export type ContinuityCheckInMethod =
  | 'login_email'
  | 'login_oauth'
  | 'login_passkey'
  | 'login_wallet'
  | 'login_handoff'
  | 'manual'
  | 'bootstrap'

export type ContinuityAdminState = 'disabled' | 'ok' | 'reminder_due' | 'warning'
export type ContinuityPublicState = 'disabled' | 'ok' | 'warning'

export interface ContinuityRowLike {
  enabled: boolean
  lastCheckInAt: Date
  reminderDays: number
  warningDays: number
  lastAdminReminderAt: Date | null
  reminderCount: number
  warningTriggeredAt: Date | null
}

export interface ContinuityEvaluation {
  enabled: boolean
  adminState: ContinuityAdminState
  publicState: ContinuityPublicState
  warningActive: boolean
  elapsedMs: number
  daysSinceCheckIn: number
  daysUntilWarning: number
  nextReminderAt: Date
  warningAt: Date
  shouldSendAdminReminder: boolean
  isFinalUrgentReminder: boolean
}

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

export function buildContinuityLinks(webBase: string, repoUrl = 'https://github.com/virvi-xr/virvi'): ContinuityLinks {
  const base = webBase.replace(/\/+$/, '')
  const repo = repoUrl.replace(/\/+$/, '')
  return {
    continuity: `${base}/continuity/`,
    exportSettings: `${base}/settings/`,
    exportGuide: `${base}/docs/dashboard/export-your-data/`,
    selfHostGuide: `${base}/docs/self-hosting/overview/`,
    recoveryDrill: `${base}/docs/self-hosting/disaster-recovery-drill/`,
    statusPage: `${base}/status/`,
    adminPage: `${base}/admin/`,
    repository: repo,
    recoverReleases: `${repo}/releases`,
  }
}

export function normalizeCheckInMethodFromSignIn(am?: string | null): ContinuityCheckInMethod {
  switch (am) {
    case 'email':
      return 'login_email'
    case 'oauth':
      return 'login_oauth'
    case 'passkey':
      return 'login_passkey'
    case 'wallet':
      return 'login_wallet'
    default:
      return 'login_handoff'
  }
}

export function evaluateContinuityState(row: ContinuityRowLike, now = new Date()): ContinuityEvaluation {
  const reminderDays = Math.max(MIN_REMINDER_DAYS, row.reminderDays || DEFAULT_REMINDER_DAYS)
  const warningDays = Math.max(reminderDays + 1, row.warningDays || DEFAULT_WARNING_DAYS)
  const elapsedMs = Math.max(0, now.getTime() - row.lastCheckInAt.getTime())
  const daysSinceCheckIn = Math.floor(elapsedMs / DAY_MS)
  const warningAt = new Date(row.lastCheckInAt.getTime() + warningDays * DAY_MS)
  const nextReminderAt = row.lastAdminReminderAt
    ? new Date(row.lastAdminReminderAt.getTime() + reminderDays * DAY_MS)
    : new Date(row.lastCheckInAt.getTime() + reminderDays * DAY_MS)
  const remainingMs = Math.max(0, warningAt.getTime() - now.getTime())
  const daysUntilWarning = remainingMs === 0 ? 0 : Math.ceil(remainingMs / DAY_MS)

  if (!row.enabled) {
    return {
      enabled: false,
      adminState: 'disabled',
      publicState: 'disabled',
      warningActive: false,
      elapsedMs,
      daysSinceCheckIn,
      daysUntilWarning,
      nextReminderAt,
      warningAt,
      shouldSendAdminReminder: false,
      isFinalUrgentReminder: false,
    }
  }

  const warningActive = elapsedMs >= warningDays * DAY_MS
  if (warningActive) {
    return {
      enabled: true,
      adminState: 'warning',
      publicState: 'warning',
      warningActive: true,
      elapsedMs,
      daysSinceCheckIn,
      daysUntilWarning: 0,
      nextReminderAt,
      warningAt,
      shouldSendAdminReminder: false,
      isFinalUrgentReminder: false,
    }
  }

  const reminderDue = elapsedMs >= reminderDays * DAY_MS
  if (!reminderDue) {
    return {
      enabled: true,
      adminState: 'ok',
      publicState: 'ok',
      warningActive: false,
      elapsedMs,
      daysSinceCheckIn,
      daysUntilWarning,
      nextReminderAt,
      warningAt,
      shouldSendAdminReminder: false,
      isFinalUrgentReminder: false,
    }
  }

  // Send weekly reminders while overdue (day 7, 14, 21, 28), plus one final urgent
  // reminder inside the last 48h if the previous reminder was >24h ago.
  const isFinalWindow = remainingMs <= FINAL_URGENT_REMINDER_HOURS * 60 * 60 * 1000
  const sinceLastReminderMs = row.lastAdminReminderAt ? now.getTime() - row.lastAdminReminderAt.getTime() : Infinity
  const cadenceDue = sinceLastReminderMs >= reminderDays * DAY_MS
  const finalUrgentDue = isFinalWindow && sinceLastReminderMs >= DAY_MS

  return {
    enabled: true,
    adminState: 'reminder_due',
    publicState: 'ok',
    warningActive: false,
    elapsedMs,
    daysSinceCheckIn,
    daysUntilWarning,
    nextReminderAt,
    warningAt,
    shouldSendAdminReminder: cadenceDue || finalUrgentDue,
    isFinalUrgentReminder: !cadenceDue && finalUrgentDue,
  }
}

export interface ContinuitySettingsValidation {
  enabled?: boolean
  reminderDays?: number
  warningDays?: number
}

export function validateContinuitySettingsPatch(
  body: Record<string, unknown>,
  current: { enabled: boolean; reminderDays: number; warningDays: number },
): { ok: true; next: { enabled: boolean; reminderDays: number; warningDays: number } } | { ok: false; error: string } {
  let enabled = current.enabled
  let reminderDays = current.reminderDays
  let warningDays = current.warningDays

  if (body.enabled !== undefined) {
    if (typeof body.enabled !== 'boolean') return { ok: false, error: 'enabled must be true or false' }
    enabled = body.enabled
  }
  if (body.reminderDays !== undefined) {
    if (typeof body.reminderDays !== 'number' || !Number.isInteger(body.reminderDays)) {
      return { ok: false, error: 'reminderDays must be a whole number' }
    }
    if (body.reminderDays < MIN_REMINDER_DAYS || body.reminderDays > MAX_REMINDER_DAYS) {
      return { ok: false, error: `reminderDays must be between ${MIN_REMINDER_DAYS} and ${MAX_REMINDER_DAYS}` }
    }
    reminderDays = body.reminderDays
  }
  if (body.warningDays !== undefined) {
    if (typeof body.warningDays !== 'number' || !Number.isInteger(body.warningDays)) {
      return { ok: false, error: 'warningDays must be a whole number' }
    }
    if (body.warningDays < MIN_WARNING_DAYS || body.warningDays > MAX_WARNING_DAYS) {
      return { ok: false, error: `warningDays must be between ${MIN_WARNING_DAYS} and ${MAX_WARNING_DAYS}` }
    }
    warningDays = body.warningDays
  }
  if (warningDays <= reminderDays) {
    return { ok: false, error: 'warningDays must be greater than reminderDays' }
  }
  return { ok: true, next: { enabled, reminderDays, warningDays } }
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

export function buildAdminReminderEmail(opts: {
  daysSinceCheckIn: number
  daysUntilWarning: number
  warningAt: Date
  links: ContinuityLinks
  isTest?: boolean
  isFinalUrgent?: boolean
}): { subject: string; html: string } {
  const { daysSinceCheckIn, daysUntilWarning, warningAt, links, isTest, isFinalUrgent } = opts
  const deadline = warningAt.toISOString().slice(0, 10)
  const prefix = isTest ? '[Test] ' : isFinalUrgent ? '[URGENT] ' : ''
  const subject = isTest
    ? '[Test] Virvi weekly operator check-in reminder'
    : `${prefix}Virvi operator check-in overdue (${daysUntilWarning} ${daysUntilWarning === 1 ? 'day' : 'days'} until public warning)`

  const intro = isTest
    ? 'This is a test of the Virvi Operator Continuity check-in reminder. Email delivery to your admin address is working.'
    : `No Virvi administrator has signed in or checked in for <strong>${daysSinceCheckIn} ${daysSinceCheckIn === 1 ? 'day' : 'days'}</strong>. If no admin checks in by <strong>${escapeHtml(deadline)}</strong> (${daysUntilWarning} ${daysUntilWarning === 1 ? 'day' : 'days'} left), Virvi will automatically warn users across the website, dashboard, status page, email, and in-world HUD that Virvi may be at risk of going unmaintained or offline.`

  const html = `
    <div style="font-family:system-ui,-apple-system,sans-serif;max-width:600px;margin:0 auto;color:#111827;line-height:1.6">
      <h2 style="margin-bottom:8px">${isTest ? 'Virvi Operator Check-in Test' : 'Virvi Operator Check-in Needed'}</h2>
      <p>${intro}</p>
      <p>To reset the timer, sign in fresh to Virvi or click <strong>Check in now</strong> on the Admin page:</p>
      <p style="margin:20px 0">
        <a href="${escapeHtml(links.adminPage)}" style="background:#2563eb;color:#ffffff;padding:10px 20px;border-radius:8px;text-decoration:none;display:inline-block;font-weight:600">Open Admin Check-in</a>
      </p>
      <p style="color:#6b7280;font-size:13px">Background token refreshes do not reset the check-in timer — a fresh admin sign-in or manual check-in click is required.</p>
    </div>
  `.trim()

  return { subject, html }
}

export function buildUserContinuityWarningEmail(opts: {
  daysSinceCheckIn: number
  lastCheckInAt: Date
  links: ContinuityLinks
}): { subject: string; html: string } {
  const { daysSinceCheckIn, lastCheckInAt, links } = opts
  const lastDate = lastCheckInAt.toISOString().slice(0, 10)
  const subject = 'Important Virvi Continuity Notice — Back up your data & self-hosting instructions'

  const html = `
    <div style="font-family:system-ui,-apple-system,sans-serif;max-width:640px;margin:0 auto;color:#111827;line-height:1.6">
      <h2 style="color:#b45309;margin-bottom:8px">Virvi Operator Continuity Warning</h2>
      <p>This is an automated continuity notice from Virvi. No Virvi administrator has checked in for <strong>${daysSinceCheckIn} days</strong> (last check-in: <strong>${escapeHtml(lastDate)}</strong>).</p>
      <p>Because Virvi is currently operated by a small team, an extended absence may mean the hosted service at <strong>virvi.io</strong> is at risk of going unmaintained or offline if the operator is incapacitated.</p>
      <h3 style="margin-top:24px;margin-bottom:8px">1. Export your data now</h3>
      <p>You can download a complete portable backup of your scenes, placements, media, and settings at any time:</p>
      <ul>
        <li>Open <a href="${escapeHtml(links.exportSettings)}">Account Settings → Export your data</a> to download your full account archive.</li>
        <li>Step-by-step instructions: <a href="${escapeHtml(links.exportGuide)}">Export your data guide</a>.</li>
      </ul>
      <h3 style="margin-top:24px;margin-bottom:8px">2. Re-host Virvi yourself (open source)</h3>
      <p>Virvi is open source and designed so anyone can run their own server and restore exported scenes without relying on virvi.io:</p>
      <ul>
        <li>Source code: <a href="${escapeHtml(links.repository)}">${escapeHtml(links.repository)}</a></li>
        <li>Self-hosting guide (Docker Compose): <a href="${escapeHtml(links.selfHostGuide)}">${escapeHtml(links.selfHostGuide)}</a></li>
        <li>Disaster recovery &amp; restore drill: <a href="${escapeHtml(links.recoveryDrill)}">${escapeHtml(links.recoveryDrill)}</a></li>
        <li>Offline export recovery CLI: <a href="${escapeHtml(links.recoverReleases)}">GitHub Releases (virvi-recover)</a></li>
      </ul>
      <p style="margin-top:24px">Check <a href="${escapeHtml(links.statusPage)}">virvi.io/status</a> or the <a href="${escapeHtml(links.continuity)}">Service Continuity Policy</a> for live updates. If an administrator checks back in, the warning banner will clear automatically.</p>
      <p style="color:#6b7280;font-size:12px">You received this one-time automated safety notice because you have a verified Virvi account. No further continuity warning emails will be sent unless the switch is reset and later triggers again.</p>
    </div>
  `.trim()

  return { subject, html }
}

export function buildInWorldContinuityNoticeText(daysSinceCheckIn: number, webBase: string): string {
  const host = webBase.replace(/^https?:\/\//i, '').replace(/\/+$/, '') || 'virvi.io'
  return `Virvi Continuity Alert: No Virvi admin has checked in for ${daysSinceCheckIn} days. Hosted Virvi may be at risk — export your scenes at ${host}/settings and see ${host}/continuity for self-hosting instructions.`
}

export function buildDiscordContinuityPayload(opts: {
  kind: 'warning' | 'resolved'
  daysSinceCheckIn: number
  lastCheckInAt: Date
  links: ContinuityLinks
}): Record<string, unknown> {
  const { kind, daysSinceCheckIn, lastCheckInAt, links } = opts
  const lastDate = lastCheckInAt.toISOString().slice(0, 10)
  if (kind === 'resolved') {
    return {
      username: 'Virvi Continuity Watchdog',
      embeds: [
        {
          title: 'Virvi Operator Check-in Restored (All Clear)',
          description: `A Virvi administrator has checked in (${lastDate}). The automated continuity warning has been cleared.`,
          color: 0x10b981,
          url: links.statusPage,
          timestamp: new Date().toISOString(),
        },
      ],
    }
  }
  return {
    username: 'Virvi Continuity Watchdog',
    embeds: [
      {
        title: 'Virvi Continuity Warning — Operator Check-in Overdue',
        description:
          `No Virvi administrator has checked in for **${daysSinceCheckIn} days** (last check-in: ${lastDate}). ` +
          `Hosted Virvi may be at risk of going unmaintained or offline. Users should export their data and can re-host Virvi from open source.`,
        color: 0xf59e0b,
        url: links.continuity,
        fields: [
          { name: 'Export your data', value: `[Account Settings](${links.exportSettings}) · [Export Guide](${links.exportGuide})`, inline: false },
          { name: 'Self-host Virvi', value: `[Self-Hosting Guide](${links.selfHostGuide}) · [Recovery Drill](${links.recoveryDrill})`, inline: false },
          { name: 'Open Source & Offline Recovery', value: `[GitHub Repository](${links.repository}) · [virvi-recover Releases](${links.recoverReleases})`, inline: false },
        ],
        timestamp: new Date().toISOString(),
      },
    ],
  }
}
