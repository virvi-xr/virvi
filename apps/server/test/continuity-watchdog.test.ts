import { describe, it, expect } from 'vitest'
import {
  buildAdminReminderEmail,
  buildContinuityLinks,
  buildDiscordContinuityPayload,
  buildInWorldContinuityNoticeText,
  buildUserContinuityWarningEmail,
  DAY_MS,
  evaluateContinuityState,
  normalizeCheckInMethodFromSignIn,
  validateContinuitySettingsPatch,
} from '../src/continuity/evaluate.js'

const BASE = new Date('2026-12-01T00:00:00.000Z')
const atDay = (days: number) => new Date(BASE.getTime() + days * DAY_MS)

describe('operator continuity check-in evaluation', () => {
  it('stays ok before the 7-day reminder threshold', () => {
    const ev = evaluateContinuityState(
      {
        enabled: true,
        lastCheckInAt: BASE,
        reminderDays: 7,
        warningDays: 30,
        lastAdminReminderAt: null,
        reminderCount: 0,
        warningTriggeredAt: null,
      },
      atDay(6.9),
    )
    expect(ev.adminState).toBe('ok')
    expect(ev.publicState).toBe('ok')
    expect(ev.warningActive).toBe(false)
    expect(ev.shouldSendAdminReminder).toBe(false)
    expect(ev.daysSinceCheckIn).toBe(6)
    expect(ev.daysUntilWarning).toBe(24)
  })

  it('triggers weekly admin reminders on day 7+ while keeping public state ok', () => {
    const day7 = evaluateContinuityState(
      {
        enabled: true,
        lastCheckInAt: BASE,
        reminderDays: 7,
        warningDays: 30,
        lastAdminReminderAt: null,
        reminderCount: 0,
        warningTriggeredAt: null,
      },
      atDay(7),
    )
    expect(day7.adminState).toBe('reminder_due')
    expect(day7.publicState).toBe('ok')
    expect(day7.warningActive).toBe(false)
    expect(day7.shouldSendAdminReminder).toBe(true)
    expect(day7.isFinalUrgentReminder).toBe(false)

    // Does not repeat on day 10 after day-7 reminder was already sent
    const day10 = evaluateContinuityState(
      {
        enabled: true,
        lastCheckInAt: BASE,
        reminderDays: 7,
        warningDays: 30,
        lastAdminReminderAt: atDay(7),
        reminderCount: 1,
        warningTriggeredAt: null,
      },
      atDay(10),
    )
    expect(day10.adminState).toBe('reminder_due')
    expect(day10.shouldSendAdminReminder).toBe(false)

    // Repeats on day 14 (7 days after last reminder)
    const day14 = evaluateContinuityState(
      {
        enabled: true,
        lastCheckInAt: BASE,
        reminderDays: 7,
        warningDays: 30,
        lastAdminReminderAt: atDay(7),
        reminderCount: 1,
        warningTriggeredAt: null,
      },
      atDay(14),
    )
    expect(day14.shouldSendAdminReminder).toBe(true)

    // Sends a final urgent reminder within the last 48h if >24h since last reminder
    const day29 = evaluateContinuityState(
      {
        enabled: true,
        lastCheckInAt: BASE,
        reminderDays: 7,
        warningDays: 30,
        lastAdminReminderAt: atDay(27),
        reminderCount: 3,
        warningTriggeredAt: null,
      },
      atDay(29),
    )
    expect(day29.shouldSendAdminReminder).toBe(true)
    expect(day29.isFinalUrgentReminder).toBe(true)
    expect(day29.publicState).toBe('ok')
  })

  it('activates the public continuity warning at day 30+', () => {
    const ev = evaluateContinuityState(
      {
        enabled: true,
        lastCheckInAt: BASE,
        reminderDays: 7,
        warningDays: 30,
        lastAdminReminderAt: atDay(28),
        reminderCount: 4,
        warningTriggeredAt: null,
      },
      atDay(30),
    )
    expect(ev.adminState).toBe('warning')
    expect(ev.publicState).toBe('warning')
    expect(ev.warningActive).toBe(true)
    expect(ev.daysSinceCheckIn).toBe(30)
    expect(ev.daysUntilWarning).toBe(0)
    expect(ev.shouldSendAdminReminder).toBe(false)
  })

  it('never warns or reminds when disabled', () => {
    const ev = evaluateContinuityState(
      {
        enabled: false,
        lastCheckInAt: BASE,
        reminderDays: 7,
        warningDays: 30,
        lastAdminReminderAt: null,
        reminderCount: 0,
        warningTriggeredAt: null,
      },
      atDay(90),
    )
    expect(ev.adminState).toBe('disabled')
    expect(ev.publicState).toBe('disabled')
    expect(ev.warningActive).toBe(false)
    expect(ev.shouldSendAdminReminder).toBe(false)
  })

  it('validates settings patches strictly', () => {
    const cur = { enabled: true, reminderDays: 7, warningDays: 30 }
    expect(validateContinuitySettingsPatch({ reminderDays: 5, warningDays: 45 }, cur)).toEqual({
      ok: true,
      next: { enabled: true, reminderDays: 5, warningDays: 45 },
    })
    expect(validateContinuitySettingsPatch({ reminderDays: 30, warningDays: 30 }, cur).ok).toBe(false)
    expect(validateContinuitySettingsPatch({ reminderDays: 0 }, cur).ok).toBe(false)
    expect(validateContinuitySettingsPatch({ warningDays: 3 }, cur).ok).toBe(false)
    expect(validateContinuitySettingsPatch({ enabled: 'yes' }, cur).ok).toBe(false)
  })

  it('builds clear emails, HUD notices, and Discord payloads with export & self-hosting instructions', () => {
    const links = buildContinuityLinks('https://virvi.io/', 'https://github.com/virvi-xr/virvi/')
    expect(links.exportGuide).toBe('https://virvi.io/docs/dashboard/export-your-data/')
    expect(links.selfHostGuide).toBe('https://virvi.io/docs/self-hosting/overview/')
    expect(links.recoverReleases).toBe('https://github.com/virvi-xr/virvi/releases')

    const reminder = buildAdminReminderEmail({
      daysSinceCheckIn: 7,
      daysUntilWarning: 23,
      warningAt: atDay(30),
      links,
    })
    expect(reminder.subject).toContain('23 days')
    expect(reminder.html).toContain('https://virvi.io/admin/')

    const userEmail = buildUserContinuityWarningEmail({
      daysSinceCheckIn: 31,
      lastCheckInAt: BASE,
      links,
    })
    expect(userEmail.html).toContain('Export your data')
    expect(userEmail.html).toContain('https://virvi.io/settings/')
    expect(userEmail.html).toContain('https://virvi.io/docs/self-hosting/overview/')
    expect(userEmail.html).toContain('https://github.com/virvi-xr/virvi/releases')

    const hud = buildInWorldContinuityNoticeText(31, 'https://virvi.io')
    expect(hud).toContain('31 days')
    expect(hud).toContain('virvi.io/settings')
    expect(hud).toContain('virvi.io/continuity')

    const warnPayload = buildDiscordContinuityPayload({
      kind: 'warning',
      daysSinceCheckIn: 31,
      lastCheckInAt: BASE,
      links,
    }) as { embeds: Array<{ title: string; fields: unknown[] }> }
    expect(warnPayload.embeds[0].title).toContain('Continuity Warning')
    expect(warnPayload.embeds[0].fields.length).toBe(3)

    const okPayload = buildDiscordContinuityPayload({
      kind: 'resolved',
      daysSinceCheckIn: 0,
      lastCheckInAt: atDay(32),
      links,
    }) as { embeds: Array<{ title: string }> }
    expect(okPayload.embeds[0].title).toContain('All Clear')

    expect(normalizeCheckInMethodFromSignIn('email')).toBe('login_email')
    expect(normalizeCheckInMethodFromSignIn('passkey')).toBe('login_passkey')
    expect(normalizeCheckInMethodFromSignIn('wallet')).toBe('login_wallet')
    expect(normalizeCheckInMethodFromSignIn('oauth')).toBe('login_oauth')
    expect(normalizeCheckInMethodFromSignIn(undefined)).toBe('login_handoff')
  })
})
