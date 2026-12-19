import { and, eq, isNotNull, isNull } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { operatorContinuityState, scenes, users } from '../db/schema.js'
import { config } from '../config.js'
import { isVirviAdmin } from '../auth/admin.js'
import { withLock } from '../errors/jobs.js'
import { sendEmail } from '../services/email.js'
import { publishOnBus } from '../realtime/bus.js'
import { userNoticeTopic, type InWorldNoticeEvent } from '../notifications/notifications.js'
import {
  buildAdminReminderEmail,
  buildContinuityLinks,
  buildDiscordContinuityPayload,
  buildInWorldContinuityNoticeText,
  buildUserContinuityWarningEmail,
  DEFAULT_REMINDER_DAYS,
  DEFAULT_WARNING_DAYS,
  evaluateContinuityState,
  normalizeCheckInMethodFromSignIn,
  type ContinuityAdminState,
  type ContinuityCheckInMethod,
  type ContinuityLinks,
  type ContinuityPublicState,
} from './evaluate.js'

const SINGLETON_ID = 'singleton'
const SWEEP_EVERY_MS = 15 * 60_000
const WARNING_CACHE_MS = 60_000
const EMAIL_BATCH_SIZE = 10
const MAX_NOTE_LEN = 240

export interface PublicContinuityStatus {
  enabled: boolean
  state: ContinuityPublicState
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
  state: ContinuityAdminState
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

let activeWarningCache: { at: number; warningActive: boolean; daysSinceCheckIn: number } | null = null

export function invalidateContinuityCache() {
  activeWarningCache = null
}

function currentLinks(): ContinuityLinks {
  return buildContinuityLinks(config.webAppUrl, config.continuityRepoUrl)
}

/** Ensures the single continuity state row exists (idempotent on first run / fresh DB). */
export async function ensureContinuityRow() {
  const [existing] = await db
    .select()
    .from(operatorContinuityState)
    .where(eq(operatorContinuityState.id, SINGLETON_ID))
    .limit(1)
  if (existing) return existing

  await db
    .insert(operatorContinuityState)
    .values({
      id: SINGLETON_ID,
      enabled: true,
      lastCheckInMethod: 'bootstrap',
      reminderDays: DEFAULT_REMINDER_DAYS,
      warningDays: DEFAULT_WARNING_DAYS,
    })
    .onConflictDoNothing()

  const [created] = await db
    .select()
    .from(operatorContinuityState)
    .where(eq(operatorContinuityState.id, SINGLETON_ID))
    .limit(1)
  return created!
}

/**
 * Records a verified admin check-in (from fresh sign-in or explicit /admin check-in button).
 * Resets overdue reminder counters and clears any active public continuity warning.
 */
export async function recordAdminCheckIn(opts: {
  userId: string
  method: ContinuityCheckInMethod
  note?: string | null
  now?: Date
}): Promise<AdminContinuityStatus> {
  const now = opts.now ?? new Date()
  const before = await ensureContinuityRow()
  const hadDiscordAlert = before.discordAlertSentAt !== null
  const cleanNote =
    typeof opts.note === 'string' && opts.note.trim()
      ? opts.note.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, MAX_NOTE_LEN)
      : null

  await db
    .update(operatorContinuityState)
    .set({
      lastCheckInAt: now,
      lastCheckInBy: opts.userId,
      lastCheckInMethod: opts.method,
      lastCheckInNote: cleanNote,
      lastAdminReminderAt: null,
      reminderCount: 0,
      warningTriggeredAt: null,
      userWarningEmailsSentAt: null,
      discordAlertSentAt: null,
      hudAlertSentAt: null,
      updatedAt: now,
    })
    .where(eq(operatorContinuityState.id, SINGLETON_ID))

  invalidateContinuityCache()

  if (hadDiscordAlert && config.continuityDiscordWebhookUrl) {
    void postDiscordContinuityWebhook({
      kind: 'resolved',
      daysSinceCheckIn: 0,
      lastCheckInAt: now,
      links: currentLinks(),
    }).catch((err) => {
      console.error('[continuity] Discord all-clear webhook failed:', err instanceof Error ? err.message : err)
    })
  }

  return getAdminContinuityStatus(now)
}

/**
 * Fire-and-forget check-in hook called on fresh admin sign-ins (email, OAuth, passkey, wallet, handoff).
 * Verifies live DB admin role before resetting the timer; never called on refresh token renewals.
 */
export function recordAdminSignInCheckIn(userId: string, signInMethod?: string | null): void {
  if (!userId) return
  void (async () => {
    try {
      if (!(await isVirviAdmin(userId))) return
      await recordAdminCheckIn({
        userId,
        method: normalizeCheckInMethodFromSignIn(signInMethod),
      })
    } catch (err) {
      // Never break user login if the continuity table isn't migrated yet or DB blips
      console.warn('[continuity] admin sign-in check-in skipped:', err instanceof Error ? err.message : err)
    }
  })()
}

export async function getPublicContinuityStatus(now = new Date()): Promise<PublicContinuityStatus> {
  const row = await ensureContinuityRow()
  const ev = evaluateContinuityState(row, now)
  activeWarningCache = { at: now.getTime(), warningActive: ev.warningActive, daysSinceCheckIn: ev.daysSinceCheckIn }
  return {
    enabled: ev.enabled,
    state: ev.publicState,
    warningActive: ev.warningActive,
    lastCheckInAt: row.lastCheckInAt.toISOString(),
    daysSinceCheckIn: ev.daysSinceCheckIn,
    warningAfterDays: row.warningDays,
    warningTriggeredAt: ev.warningActive ? (row.warningTriggeredAt ?? ev.warningAt).toISOString() : null,
    links: currentLinks(),
    checkedAt: now.toISOString(),
  }
}

export async function getAdminContinuityStatus(now = new Date()): Promise<AdminContinuityStatus> {
  const row = await ensureContinuityRow()
  const ev = evaluateContinuityState(row, now)
  let lastCheckInByName: string | null = null
  if (row.lastCheckInBy) {
    const [u] = await db
      .select({ displayName: users.displayName, email: users.email })
      .from(users)
      .where(eq(users.id, row.lastCheckInBy))
      .limit(1)
    lastCheckInByName = u?.displayName || u?.email || null
  }
  return {
    enabled: ev.enabled,
    state: ev.adminState,
    warningActive: ev.warningActive,
    lastCheckInAt: row.lastCheckInAt.toISOString(),
    lastCheckInById: row.lastCheckInBy ?? null,
    lastCheckInByName,
    lastCheckInMethod: row.lastCheckInMethod,
    lastCheckInNote: row.lastCheckInNote ?? null,
    reminderDays: row.reminderDays,
    warningDays: row.warningDays,
    daysSinceCheckIn: ev.daysSinceCheckIn,
    daysUntilWarning: ev.daysUntilWarning,
    nextReminderAt: ev.nextReminderAt.toISOString(),
    warningAt: ev.warningAt.toISOString(),
    lastAdminReminderAt: row.lastAdminReminderAt ? row.lastAdminReminderAt.toISOString() : null,
    reminderCount: row.reminderCount,
    warningTriggeredAt: row.warningTriggeredAt ? row.warningTriggeredAt.toISOString() : null,
    userWarningEmailsSentAt: row.userWarningEmailsSentAt ? row.userWarningEmailsSentAt.toISOString() : null,
    discordAlertSentAt: row.discordAlertSentAt ? row.discordAlertSentAt.toISOString() : null,
    hudAlertSentAt: row.hudAlertSentAt ? row.hudAlertSentAt.toISOString() : null,
    channels: {
      smtpConfigured: !!config.smtpHost,
      discordConfigured: !!config.continuityDiscordWebhookUrl,
      inWorldHudEnabled: true,
    },
    links: currentLinks(),
    checkedAt: now.toISOString(),
  }
}

export async function updateContinuitySettings(
  next: { enabled: boolean; reminderDays: number; warningDays: number },
  now = new Date(),
): Promise<AdminContinuityStatus> {
  await ensureContinuityRow()
  await db
    .update(operatorContinuityState)
    .set({
      enabled: next.enabled,
      reminderDays: next.reminderDays,
      warningDays: next.warningDays,
      updatedAt: now,
    })
    .where(eq(operatorContinuityState.id, SINGLETON_ID))
  invalidateContinuityCache()
  return getAdminContinuityStatus(now)
}

/**
 * Fast cached helper for VirviSceneRoom onJoin so scene owners joining in-world while the
 * 30-day continuity warning is active immediately receive an in-world HUD alert banner.
 */
export async function getActiveInWorldContinuityNotice(now = new Date()): Promise<{ kind: 'continuity_warning'; text: string } | null> {
  if (!activeWarningCache || now.getTime() - activeWarningCache.at > WARNING_CACHE_MS) {
    try {
      const row = await ensureContinuityRow()
      const ev = evaluateContinuityState(row, now)
      activeWarningCache = {
        at: now.getTime(),
        warningActive: ev.warningActive,
        daysSinceCheckIn: ev.daysSinceCheckIn,
      }
    } catch {
      return null
    }
  }
  if (!activeWarningCache.warningActive) return null
  return {
    kind: 'continuity_warning',
    text: buildInWorldContinuityNoticeText(activeWarningCache.daysSinceCheckIn, config.webAppUrl),
  }
}

async function postDiscordContinuityWebhook(opts: {
  kind: 'warning' | 'resolved'
  daysSinceCheckIn: number
  lastCheckInAt: Date
  links: ContinuityLinks
  fetchImpl?: typeof fetch
}): Promise<boolean> {
  const url = config.continuityDiscordWebhookUrl
  if (!url) return false
  const payload = buildDiscordContinuityPayload(opts)
  const res = await (opts.fetchImpl ?? fetch)(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10_000),
  })
  if (!res.ok) {
    throw new Error(`Discord webhook HTTP ${res.status}`)
  }
  return true
}

export async function sendAdminTestReminder(adminUserId: string): Promise<{ sent: boolean; to: string | null }> {
  const [admin] = await db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, adminUserId))
    .limit(1)
  if (!admin?.email) return { sent: false, to: null }

  const status = await getAdminContinuityStatus()
  const { subject, html } = buildAdminReminderEmail({
    daysSinceCheckIn: status.daysSinceCheckIn,
    daysUntilWarning: status.daysUntilWarning,
    warningAt: new Date(status.warningAt),
    links: currentLinks(),
    isTest: true,
  })
  const sent = await sendEmail(admin.email, subject, html)
  return { sent, to: admin.email }
}

/**
 * Periodic watchdog pass (run under advisory lock).
 * - Days 7..29: emails all active admins on a weekly cadence (+ 48h urgent reminder).
 * - Day 30+: triggers public warning, sends one-time email to verified users, posts to
 *   optional Discord webhook, and pushes in-world HUD alert to online scene owners.
 */
export async function runContinuitySweep(now = new Date()): Promise<{
  state: ContinuityAdminState
  adminRemindersSent: number
  userWarningsSent: number
  discordPosted: boolean
  hudOwnersNotified: number
}> {
  const row = await ensureContinuityRow()
  const ev = evaluateContinuityState(row, now)
  activeWarningCache = { at: now.getTime(), warningActive: ev.warningActive, daysSinceCheckIn: ev.daysSinceCheckIn }

  let adminRemindersSent = 0
  let userWarningsSent = 0
  let discordPosted = false
  let hudOwnersNotified = 0
  const links = currentLinks()

  if (!ev.enabled || ev.adminState === 'ok') {
    return { state: ev.adminState, adminRemindersSent, userWarningsSent, discordPosted, hudOwnersNotified }
  }

  // ── Phase 1: Weekly admin check-in reminders (days 7..29) ────────────────
  if (ev.adminState === 'reminder_due' && ev.shouldSendAdminReminder) {
    const admins = await db
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(and(eq(users.role, 'admin'), isNull(users.suspendedAt), isNotNull(users.email)))

    const { subject, html } = buildAdminReminderEmail({
      daysSinceCheckIn: ev.daysSinceCheckIn,
      daysUntilWarning: ev.daysUntilWarning,
      warningAt: ev.warningAt,
      links,
      isFinalUrgent: ev.isFinalUrgentReminder,
    })

    for (const admin of admins) {
      if (!admin.email) continue
      try {
        if (await sendEmail(admin.email, subject, html)) adminRemindersSent++
      } catch (err) {
        console.error('[continuity] admin reminder email failed:', err instanceof Error ? err.message : err)
      }
    }

    await db
      .update(operatorContinuityState)
      .set({
        lastAdminReminderAt: now,
        reminderCount: row.reminderCount + 1,
        updatedAt: now,
      })
      .where(eq(operatorContinuityState.id, SINGLETON_ID))

    return { state: ev.adminState, adminRemindersSent, userWarningsSent, discordPosted, hudOwnersNotified }
  }

  // ── Phase 2: 30-day public dead man's switch triggered ─────────────────────
  if (ev.adminState === 'warning') {
    if (!row.warningTriggeredAt) {
      await db
        .update(operatorContinuityState)
        .set({ warningTriggeredAt: now, updatedAt: now })
        .where(and(eq(operatorContinuityState.id, SINGLETON_ID), isNull(operatorContinuityState.warningTriggeredAt)))
    }

    // 2a. One-time continuity warning email to all verified non-trial users (atomic claim-first)
    if (!row.userWarningEmailsSentAt && config.smtpHost) {
      const claimed = await db
        .update(operatorContinuityState)
        .set({ userWarningEmailsSentAt: now, updatedAt: now })
        .where(and(eq(operatorContinuityState.id, SINGLETON_ID), isNull(operatorContinuityState.userWarningEmailsSentAt)))
        .returning({ id: operatorContinuityState.id })

      if (claimed.length) {
        const recipients = await db
          .select({ email: users.email })
          .from(users)
          .where(
            and(
              eq(users.isTrial, false),
              isNull(users.suspendedAt),
              isNotNull(users.email),
              isNotNull(users.emailVerifiedAt),
            ),
          )
        const { subject, html } = buildUserContinuityWarningEmail({
          daysSinceCheckIn: ev.daysSinceCheckIn,
          lastCheckInAt: row.lastCheckInAt,
          links,
        })
        for (let i = 0; i < recipients.length; i += EMAIL_BATCH_SIZE) {
          const batch = recipients.slice(i, i + EMAIL_BATCH_SIZE)
          await Promise.all(
            batch.map(async (r) => {
              if (!r.email) return
              try {
                if (await sendEmail(r.email, subject, html)) userWarningsSent++
              } catch (err) {
                console.error('[continuity] user warning email failed:', err instanceof Error ? err.message : err)
              }
            }),
          )
        }
      }
    }

    // 2b. Optional Discord webhook alert (atomic claim-first)
    if (!row.discordAlertSentAt && config.continuityDiscordWebhookUrl) {
      const claimed = await db
        .update(operatorContinuityState)
        .set({ discordAlertSentAt: now, updatedAt: now })
        .where(and(eq(operatorContinuityState.id, SINGLETON_ID), isNull(operatorContinuityState.discordAlertSentAt)))
        .returning({ id: operatorContinuityState.id })

      if (claimed.length) {
        try {
          discordPosted = await postDiscordContinuityWebhook({
            kind: 'warning',
            daysSinceCheckIn: ev.daysSinceCheckIn,
            lastCheckInAt: row.lastCheckInAt,
            links,
          })
        } catch (err) {
          // Allow retry on next sweep if webhook delivery failed
          await db
            .update(operatorContinuityState)
            .set({ discordAlertSentAt: null, updatedAt: new Date() })
            .where(eq(operatorContinuityState.id, SINGLETON_ID))
          console.error('[continuity] Discord warning webhook failed:', err instanceof Error ? err.message : err)
        }
      }
    }

    // 2c. In-world HUD alert push to currently-connected scene owners (atomic claim-first)
    if (!row.hudAlertSentAt) {
      const claimed = await db
        .update(operatorContinuityState)
        .set({ hudAlertSentAt: now, updatedAt: now })
        .where(and(eq(operatorContinuityState.id, SINGLETON_ID), isNull(operatorContinuityState.hudAlertSentAt)))
        .returning({ id: operatorContinuityState.id })

      if (claimed.length) {
        const owners = await db
          .selectDistinct({ ownerId: scenes.ownerId })
          .from(scenes)
          .where(isNull(scenes.deletedAt))
        const text = buildInWorldContinuityNoticeText(ev.daysSinceCheckIn, config.webAppUrl)
        for (const o of owners) {
          try {
            await publishOnBus(userNoticeTopic(o.ownerId), {
              type: 'notice',
              kind: 'continuity_warning',
              text,
            } satisfies InWorldNoticeEvent)
            hudOwnersNotified++
          } catch (err) {
            console.error('[continuity] HUD broadcast failed:', err instanceof Error ? err.message : err)
          }
        }
      }
    }
  }

  return { state: ev.adminState, adminRemindersSent, userWarningsSent, discordPosted, hudOwnersNotified }
}

/** Runs the operator continuity watchdog every 15 minutes on one instance (advisory lock). */
export function startContinuityJobs(): () => void {
  if (!config.continuityWatchdogEnabled) return () => {}
  let running = false
  const tick = async () => {
    if (running) return
    running = true
    try {
      const res = await withLock('continuity:watchdog', () => runContinuitySweep())
      if (res && (res.adminRemindersSent || res.userWarningsSent || res.discordPosted || res.hudOwnersNotified)) {
        console.log(
          `[continuity] sweep state=${res.state} adminReminders=${res.adminRemindersSent} userWarnings=${res.userWarningsSent} discord=${res.discordPosted} hudOwners=${res.hudOwnersNotified}`,
        )
      }
    } catch (err) {
      console.error('[continuity] watchdog sweep failed:', err instanceof Error ? err.message : err)
    } finally {
      running = false
    }
  }
  const timers = [setInterval(tick, SWEEP_EVERY_MS), setTimeout(tick, 30_000)]
  for (const t of timers) t.unref()
  return () => {
    for (const t of timers) clearTimeout(t)
  }
}
