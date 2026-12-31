import { createHmac, randomBytes } from 'crypto'
import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { assetLibraryItems, dmcaCounterNotices, dmcaNotices, users } from '../db/schema.js'
import { config } from '../config.js'
import { dashboardUrl } from '../http/dashboard-url.js'
import { isUuid } from '../auth/scene-from.js'
import { noteSuspension } from '../auth/suspensions.js'
import { sendEmail } from '../services/email.js'
import { emailOwner, escapeHtml, logModeration, oneLine } from '../library/moderation-log.js'
import { notify } from '../notifications/notifications.js'

/**
 * IP & DMCA takedown process (LIV-35):
 * - Statutory 17 U.S.C. § 512(c)(3) takedown notice intake
 * - Statutory 17 U.S.C. § 512(g)(3) counter-notice intake & 14-day restoration clock
 * - Repeat-infringer policy (default 3 active upheld strikes → automatic suspension)
 * - Logged in `moderation_actions` and reviewed in the Admin Moderation queue.
 */

export const DMCA_STRIKE_SUSPEND_THRESHOLD = 3
export const DMCA_COUNTER_RESTORE_DAYS = 14
export const DMCA_MAX_URLS = 20
export const DMCA_TEXT_MAX = 4000
export const DMCA_SHORT_MAX = 300

export class DmcaError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message)
  }
}

export interface DmcaPolicyInfo {
  agentName: string
  organization: string
  email: string
  phone: string | null
  address: string
  registrationNumber: string | null
  strikeThreshold: number
  counterRestoreDays: number
}

export function dmcaPolicyInfo(): DmcaPolicyInfo {
  return {
    agentName: process.env.DMCA_AGENT_NAME?.trim() || 'Designated Copyright Agent',
    organization: process.env.DMCA_AGENT_ORG?.trim() || 'Livication LLC',
    email: process.env.DMCA_AGENT_EMAIL?.trim() || 'dmca@virvi.io',
    phone: process.env.DMCA_AGENT_PHONE?.trim() || null,
    address: process.env.DMCA_AGENT_ADDRESS?.trim() || '255 East Drive, Suite L, Melbourne, FL 32904, USA',
    registrationNumber: process.env.DMCA_AGENT_REG_NUMBER?.trim() || null,
    strikeThreshold: DMCA_STRIKE_SUSPEND_THRESHOLD,
    counterRestoreDays: DMCA_COUNTER_RESTORE_DAYS,
  }
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function cleanText(raw: unknown, field: string, min: number, max: number): string {
  if (typeof raw !== 'string') throw new DmcaError(400, `bad_${field}`, `${field} is required.`)
  const trimmed = raw.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').trim()
  if (trimmed.length < min || trimmed.length > max) {
    throw new DmcaError(400, `bad_${field}`, `${field} must be between ${min} and ${max} characters.`)
  }
  return trimmed
}

function cleanOptionalText(raw: unknown, field: string, max: number): string | null {
  if (raw == null || raw === '') return null
  if (typeof raw !== 'string') throw new DmcaError(400, `bad_${field}`, `${field} must be text.`)
  const trimmed = raw.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').trim()
  if (!trimmed) return null
  if (trimmed.length > max) throw new DmcaError(400, `bad_${field}`, `${field} must be at most ${max} characters.`)
  return trimmed
}

function cleanEmail(raw: unknown, field: string): string {
  const value = cleanText(raw, field, 3, 254).toLowerCase()
  if (!EMAIL_RE.test(value)) throw new DmcaError(400, `bad_${field}`, 'Enter a valid email address.')
  return value
}

function cleanPublicUrl(raw: unknown, field: string): string {
  if (typeof raw !== 'string') throw new DmcaError(400, `bad_${field}`, 'Enter a valid https:// URL.')
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 2048 || /[\x00-\x1f\x7f\s]/.test(trimmed)) {
    throw new DmcaError(400, `bad_${field}`, 'Enter a valid https:// URL.')
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new DmcaError(400, `bad_${field}`, 'Enter a valid https:// URL.')
  }
  if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.username || parsed.password) {
    throw new DmcaError(400, `bad_${field}`, 'URLs must start with https:// or http:// and contain no credentials.')
  }
  return parsed.toString()
}

function cleanUrlList(raw: unknown): string[] {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
      : null
  if (!list || list.length === 0) {
    throw new DmcaError(400, 'bad_infringing_urls', 'List at least one allegedly infringing URL on Virvi.')
  }
  if (list.length > DMCA_MAX_URLS) {
    throw new DmcaError(400, 'bad_infringing_urls', `Include at most ${DMCA_MAX_URLS} URLs per notice.`)
  }
  return [...new Set(list.map((u) => cleanPublicUrl(u, 'infringing_url')))]
}

function hashReporter(ip: string | undefined): string | null {
  if (!ip) return null
  return createHmac('sha256', config.jwtSecret || 'dmca-dev-secret').update(ip).digest('hex').slice(0, 32)
}

function generateCaseNumber(now = new Date()): string {
  const year = now.getUTCFullYear()
  const code = randomBytes(3).toString('hex').toUpperCase()
  return `DMCA-${year}-${code}`
}

/** Public 17 U.S.C. § 512(c)(3) DMCA takedown notice submission. */
export async function submitDmcaNotice(raw: Record<string, unknown>, reporterIp?: string, now = new Date()) {
  const claimantName = cleanText(raw.claimantName, 'claimant_name', 2, DMCA_SHORT_MAX)
  const claimantOrganization = cleanOptionalText(raw.claimantOrganization, 'claimant_organization', DMCA_SHORT_MAX)
  const claimantEmail = cleanEmail(raw.claimantEmail, 'claimant_email')
  const claimantPhone = cleanOptionalText(raw.claimantPhone, 'claimant_phone', 60)
  const claimantAddress = cleanText(raw.claimantAddress, 'claimant_address', 5, 600)
  const workDescription = cleanText(raw.workDescription, 'work_description', 10, DMCA_TEXT_MAX)
  const workUrl = raw.workUrl ? cleanPublicUrl(raw.workUrl, 'work_url') : null
  const infringingUrls = cleanUrlList(raw.infringingUrls)
  if (raw.goodFaithConfirmed !== true) {
    throw new DmcaError(400, 'missing_good_faith', 'Confirm your good-faith belief that the use is not authorized.')
  }
  if (raw.perjuryConfirmed !== true) {
    throw new DmcaError(400, 'missing_perjury', 'Confirm under penalty of perjury that the notice is accurate and you are authorized to act.')
  }
  const signature = cleanText(raw.signature, 'signature', 2, DMCA_SHORT_MAX)

  const caseNumber = generateCaseNumber(now)
  const [notice] = await db.insert(dmcaNotices).values({
    caseNumber,
    status: 'open',
    claimantName,
    claimantOrganization,
    claimantEmail,
    claimantPhone,
    claimantAddress,
    workDescription,
    workUrl,
    infringingUrls,
    goodFaithConfirmed: true,
    perjuryConfirmed: true,
    signature,
    reporterHash: hashReporter(reporterIp),
    createdAt: now,
    updatedAt: now,
  }).returning()

  if (config.arReportsEmail) {
    void sendEmail(
      config.arReportsEmail,
      `DMCA Takedown Notice ${caseNumber} — ${oneLine(claimantName)}`,
      `<h2>New DMCA Takedown Notice (${escapeHtml(caseNumber)})</h2>
      <p><b>Claimant:</b> ${escapeHtml(claimantName)}${claimantOrganization ? ` (${escapeHtml(claimantOrganization)})` : ''} &lt;${escapeHtml(claimantEmail)}&gt;</p>
      <p><b>Copyrighted work:</b> ${escapeHtml(workDescription)}</p>
      <p><b>Allegedly infringing URL(s):</b><br>${infringingUrls.map((u) => escapeHtml(u)).join('<br>')}</p>
      <p><a href="${dashboardUrl('/admin')}">Review in Virvi Admin Moderation</a></p>`,
    ).catch((err) => console.error('[dmca] admin notification email failed:', err instanceof Error ? err.message : err))
  }

  return { id: notice.id, caseNumber: notice.caseNumber, status: notice.status, createdAt: notice.createdAt.toISOString() }
}

/** Signed-in user's own upheld/counter-noticed/restored DMCA notices and active strike count. */
export async function myDmcaNotices(userId: string) {
  const rows = await db.select().from(dmcaNotices)
    .where(eq(dmcaNotices.targetUserId, userId))
    .orderBy(desc(dmcaNotices.createdAt))
    .limit(100)
  const noticeIds = rows.map((r) => r.id)
  const counters = noticeIds.length
    ? await db.select().from(dmcaCounterNotices)
        .where(inArray(dmcaCounterNotices.noticeId, noticeIds))
        .orderBy(desc(dmcaCounterNotices.createdAt))
    : []
  const latestCounterByNotice = new Map<string, typeof dmcaCounterNotices.$inferSelect>()
  for (const c of counters) {
    if (!latestCounterByNotice.has(c.noticeId)) latestCounterByNotice.set(c.noticeId, c)
  }
  const activeStrikes = rows.filter((r) => r.strikeActive).length
  return {
    activeStrikes,
    strikeThreshold: DMCA_STRIKE_SUSPEND_THRESHOLD,
    notices: rows.map((n) => {
      const counter = latestCounterByNotice.get(n.id)
      return {
        id: n.id,
        caseNumber: n.caseNumber,
        status: n.status,
        strikeActive: n.strikeActive,
        targetType: n.targetType,
        targetId: n.targetId,
        infringingUrls: n.infringingUrls,
        reviewedAt: n.reviewedAt?.toISOString() ?? null,
        restoreEligibleAt: n.restoreEligibleAt?.toISOString() ?? null,
        counterNotice: counter
          ? { id: counter.id, status: counter.status, createdAt: counter.createdAt.toISOString(), forwardedAt: counter.forwardedAt?.toISOString() ?? null }
          : null,
      }
    }),
  }
}

/** 17 U.S.C. § 512(g)(3) counter-notice submission by the affected Virvi account holder. */
export async function submitDmcaCounterNotice(raw: Record<string, unknown>, userId: string, now = new Date()) {
  const ref = cleanText(raw.caseNumber ?? raw.noticeId, 'case_number', 4, 64)
  const notice = isUuid(ref)
    ? await db.query.dmcaNotices.findFirst({ where: eq(dmcaNotices.id, ref) })
    : await db.query.dmcaNotices.findFirst({ where: sql`upper(${dmcaNotices.caseNumber}) = upper(${ref})` })
  if (!notice) throw new DmcaError(404, 'notice_not_found', 'DMCA notice not found. Check the case number from your removal email.')
  if (notice.targetUserId && notice.targetUserId !== userId) {
    throw new DmcaError(403, 'forbidden', 'Only the account affected by this takedown notice can file a counter-notice.')
  }
  if (notice.status !== 'upheld') {
    throw new DmcaError(409, 'not_eligible', notice.status === 'counter_noticed'
      ? 'A counter-notice is already on file for this case.'
      : 'Counter-notices can only be filed for upheld takedown notices.')
  }

  const respondentName = cleanText(raw.respondentName, 'respondent_name', 2, DMCA_SHORT_MAX)
  const respondentEmail = cleanEmail(raw.respondentEmail, 'respondent_email')
  const respondentPhone = cleanOptionalText(raw.respondentPhone, 'respondent_phone', 60)
  const respondentAddress = cleanText(raw.respondentAddress, 'respondent_address', 5, 600)
  const removedMaterialDescription = cleanText(raw.removedMaterialDescription, 'removed_material_description', 10, DMCA_TEXT_MAX)
  const goodFaithStatement = cleanText(raw.goodFaithStatement, 'good_faith_statement', 10, DMCA_TEXT_MAX)
  if (raw.perjuryConfirmed !== true) {
    throw new DmcaError(400, 'missing_perjury', 'Confirm under penalty of perjury that the removal was a mistake or misidentification.')
  }
  if (raw.jurisdictionConsent !== true) {
    throw new DmcaError(400, 'missing_jurisdiction_consent', 'Confirm consent to federal district court jurisdiction as required by 17 U.S.C. § 512(g)(3).')
  }
  const signature = cleanText(raw.signature, 'signature', 2, DMCA_SHORT_MAX)

  const counter = await db.transaction(async (tx) => {
    const [existing] = await tx.select({ id: dmcaCounterNotices.id }).from(dmcaCounterNotices)
      .where(and(eq(dmcaCounterNotices.noticeId, notice.id), inArray(dmcaCounterNotices.status, ['pending', 'forwarded'])))
      .limit(1)
    if (existing) throw new DmcaError(409, 'counter_notice_exists', 'A counter-notice is already open for this case.')

    const [created] = await tx.insert(dmcaCounterNotices).values({
      noticeId: notice.id,
      userId,
      respondentName,
      respondentEmail,
      respondentPhone,
      respondentAddress,
      removedMaterialDescription,
      goodFaithStatement,
      perjuryConfirmed: true,
      jurisdictionConsent: true,
      signature,
      status: 'pending',
      createdAt: now,
    }).returning()
    await tx.update(dmcaNotices).set({ status: 'counter_noticed', updatedAt: now }).where(eq(dmcaNotices.id, notice.id))
    return created
  })

  if (config.arReportsEmail) {
    void sendEmail(
      config.arReportsEmail,
      `DMCA Counter-Notice for ${notice.caseNumber}`,
      `<h2>DMCA Counter-Notice Received (${escapeHtml(notice.caseNumber)})</h2>
      <p><b>Respondent:</b> ${escapeHtml(respondentName)} &lt;${escapeHtml(respondentEmail)}&gt;</p>
      <p><b>Removed material:</b> ${escapeHtml(removedMaterialDescription)}</p>
      <p><b>Statement:</b> ${escapeHtml(goodFaithStatement)}</p>
      <p><a href="${dashboardUrl('/admin')}">Review in Virvi Admin Moderation</a></p>`,
    ).catch((err) => console.error('[dmca] counter-notice admin email failed:', err instanceof Error ? err.message : err))
  }

  return { id: counter.id, noticeId: notice.id, caseNumber: notice.caseNumber, status: counter.status }
}

const VALID_TARGET_TYPES = new Set(['asset', 'event', 'scene', 'media', 'other'])

/** Admin review of a DMCA takedown notice: uphold (apply takedown + repeat-infringer strike) or dismiss. */
export async function decideDmcaNotice(
  noticeId: string,
  decision: 'upheld' | 'dismissed',
  opts: { targetType?: unknown; targetId?: unknown; targetUserId?: unknown; targetUserEmail?: unknown; adminNotes?: unknown },
  adminId: string,
  now = new Date(),
) {
  if (!isUuid(noticeId)) throw new DmcaError(404, 'notice_not_found', 'DMCA notice not found.')
  const adminNotes = cleanOptionalText(opts.adminNotes, 'admin_notes', DMCA_TEXT_MAX)
  const targetType = typeof opts.targetType === 'string' && VALID_TARGET_TYPES.has(opts.targetType) ? opts.targetType : null
  const targetId = cleanOptionalText(opts.targetId, 'target_id', 120)

  let resolvedTargetUserId: string | null = typeof opts.targetUserId === 'string' && isUuid(opts.targetUserId) ? opts.targetUserId : null
  if (!resolvedTargetUserId && typeof opts.targetUserEmail === 'string' && opts.targetUserEmail.trim()) {
    const email = opts.targetUserEmail.trim().toLowerCase()
    const u = await db.query.users.findFirst({ where: sql`lower(${users.email}) = ${email}`, columns: { id: true } })
    if (!u) throw new DmcaError(400, 'target_user_not_found', 'No Virvi account found for that email address.')
    resolvedTargetUserId = u.id
  }

  const outcome = await db.transaction(async (tx) => {
    const [notice] = await tx.select().from(dmcaNotices).where(eq(dmcaNotices.id, noticeId)).for('update')
    if (!notice) throw new DmcaError(404, 'notice_not_found', 'DMCA notice not found.')
    if (notice.status !== 'open') {
      throw new DmcaError(409, 'already_decided', `This notice is already ${notice.status}.`)
    }

    let ownerId = resolvedTargetUserId ?? notice.targetUserId
    let takenDownAssetName: string | null = null

    if (decision === 'upheld' && targetType === 'asset' && targetId && isUuid(targetId)) {
      const [asset] = await tx.update(assetLibraryItems)
        .set({ takenDownAt: now, takedownReason: `DMCA takedown (${notice.caseNumber})` })
        .where(eq(assetLibraryItems.id, targetId))
        .returning({ id: assetLibraryItems.id, name: assetLibraryItems.name, uploadedBy: assetLibraryItems.uploadedBy })
      if (asset) {
        takenDownAssetName = asset.name
        if (!ownerId && asset.uploadedBy) ownerId = asset.uploadedBy
      }
    }

    const strikeActive = decision === 'upheld' && !!ownerId
    const [updated] = await tx.update(dmcaNotices).set({
      status: decision,
      targetType: targetType ?? notice.targetType,
      targetId: targetId ?? notice.targetId,
      targetUserId: ownerId,
      strikeActive,
      adminNotes,
      reviewedBy: adminId,
      reviewedAt: now,
      updatedAt: now,
    }).where(eq(dmcaNotices.id, noticeId)).returning()

    await logModeration({
      targetType: 'dmca_notice',
      targetId: notice.id,
      action: decision === 'upheld' ? 'dmca_upheld' : 'dmca_dismissed',
      reason: adminNotes ?? `${notice.caseNumber} (${decision})`,
      actorId: adminId,
      ownerId,
    }, tx)

    let activeStrikes = 0
    let autoSuspended = false
    if (decision === 'upheld' && ownerId) {
      const [countRow] = await tx.select({ n: sql<number>`count(*)::int` }).from(dmcaNotices)
        .where(and(eq(dmcaNotices.targetUserId, ownerId), eq(dmcaNotices.strikeActive, true)))
      activeStrikes = Number(countRow?.n ?? 0)
      if (activeStrikes >= DMCA_STRIKE_SUSPEND_THRESHOLD) {
        const [targetUser] = await tx.select({ id: users.id, role: users.role, suspendedAt: users.suspendedAt })
          .from(users).where(eq(users.id, ownerId))
        if (targetUser && targetUser.role !== 'admin' && !targetUser.suspendedAt) {
          const reason = `Repeat copyright infringement (${activeStrikes} upheld DMCA notices; latest ${notice.caseNumber})`
          await tx.update(users).set({ suspendedAt: now, suspendedReason: reason }).where(eq(users.id, ownerId))
          await logModeration({
            targetType: 'user',
            targetId: ownerId,
            action: 'account_suspended',
            reason,
            actorId: adminId,
            ownerId,
          }, tx)
          autoSuspended = true
        }
      }
    }

    return { updated, ownerId, activeStrikes, autoSuspended, takenDownAssetName }
  })

  if (outcome.autoSuspended && outcome.ownerId) {
    noteSuspension(outcome.ownerId, true)
  }

  // Notify affected account (warning / strike notice + counter-notice link, or repeat-infringer suspension)
  if (decision === 'upheld' && outcome.ownerId) {
    const dmcaLink = dashboardUrl('/dmca/#counter-notice')
    const reason = outcome.autoSuspended
      ? `Your account was suspended under Virvi's repeat-infringer policy after ${outcome.activeStrikes} upheld DMCA notices (latest: ${outcome.updated.caseNumber}).`
      : `Content on your account was removed under DMCA notice ${outcome.updated.caseNumber} (strike ${outcome.activeStrikes} of ${DMCA_STRIKE_SUSPEND_THRESHOLD}). If you believe this was a mistake, file a counter-notice at /dmca.`
    await notify(outcome.ownerId, 'account_warning', { reason, caseNumber: outcome.updated.caseNumber, strikes: outcome.activeStrikes })
    await emailOwner(
      outcome.ownerId,
      outcome.autoSuspended
        ? `Virvi account suspended — repeat copyright infringement (${outcome.updated.caseNumber})`
        : `DMCA takedown notice (${outcome.updated.caseNumber}) — strike ${outcome.activeStrikes} of ${DMCA_STRIKE_SUSPEND_THRESHOLD}`,
      `<p>${escapeHtml(reason)}</p>
      ${outcome.takenDownAssetName ? `<p>Removed item: <b>${escapeHtml(outcome.takenDownAssetName)}</b></p>` : ''}
      <p>Case number: <b>${escapeHtml(outcome.updated.caseNumber)}</b></p>
      <p>If you believe this removal was due to mistake or misidentification, you may submit a statutory DMCA counter-notice at <a href="${dmcaLink}">${escapeHtml(dmcaLink)}</a>.</p>`,
    )
  }

  // Best-effort status update email to claimant
  void sendEmail(
    outcome.updated.claimantEmail,
    `Update on your DMCA notice (${outcome.updated.caseNumber})`,
    decision === 'upheld'
      ? `<p>We have reviewed your DMCA takedown notice <b>${escapeHtml(outcome.updated.caseNumber)}</b> and removed or disabled access to the identified material.</p>`
      : `<p>We have reviewed your DMCA takedown notice <b>${escapeHtml(outcome.updated.caseNumber)}</b> and were unable to act on it as submitted.${adminNotes ? ` Note: ${escapeHtml(adminNotes)}` : ''}</p>`,
  ).catch(() => {})

  return {
    notice: outcome.updated,
    activeStrikes: outcome.activeStrikes,
    autoSuspended: outcome.autoSuspended,
  }
}

/** Admin review of a DMCA counter-notice: forward to claimant (starts 14-day clock), restore content (clears strike), or reject. */
export async function decideDmcaCounterNotice(
  counterNoticeId: string,
  decision: 'forwarded' | 'restored' | 'rejected',
  adminNotesRaw: unknown,
  adminId: string,
  now = new Date(),
) {
  if (!isUuid(counterNoticeId)) throw new DmcaError(404, 'counter_notice_not_found', 'Counter-notice not found.')
  const adminNotes = cleanOptionalText(adminNotesRaw, 'admin_notes', DMCA_TEXT_MAX)

  const outcome = await db.transaction(async (tx) => {
    const [counter] = await tx.select().from(dmcaCounterNotices).where(eq(dmcaCounterNotices.id, counterNoticeId)).for('update')
    if (!counter) throw new DmcaError(404, 'counter_notice_not_found', 'Counter-notice not found.')
    const [notice] = await tx.select().from(dmcaNotices).where(eq(dmcaNotices.id, counter.noticeId)).for('update')
    if (!notice) throw new DmcaError(404, 'notice_not_found', 'Parent DMCA notice not found.')

    if (decision === 'forwarded' && counter.status !== 'pending') {
      throw new DmcaError(409, 'invalid_transition', 'Only pending counter-notices can be forwarded.')
    }
    if ((decision === 'restored' || decision === 'rejected') && counter.status !== 'pending' && counter.status !== 'forwarded') {
      throw new DmcaError(409, 'invalid_transition', `This counter-notice is already ${counter.status}.`)
    }

    const restoreEligibleAt = decision === 'forwarded'
      ? new Date(now.getTime() + DMCA_COUNTER_RESTORE_DAYS * 24 * 3_600_000)
      : notice.restoreEligibleAt

    const [updatedCounter] = await tx.update(dmcaCounterNotices).set({
      status: decision,
      adminNotes: adminNotes ?? counter.adminNotes,
      reviewedBy: adminId,
      forwardedAt: decision === 'forwarded' ? now : counter.forwardedAt,
      resolvedAt: decision === 'forwarded' ? null : now,
    }).where(eq(dmcaCounterNotices.id, counter.id)).returning()

    const nextNoticeStatus = decision === 'restored' ? 'restored' : decision === 'rejected' ? 'upheld' : 'counter_noticed'
    const nextStrikeActive = decision === 'restored' ? false : notice.strikeActive
    const [updatedNotice] = await tx.update(dmcaNotices).set({
      status: nextNoticeStatus,
      strikeActive: nextStrikeActive,
      restoreEligibleAt,
      updatedAt: now,
    }).where(eq(dmcaNotices.id, notice.id)).returning()

    if (decision === 'restored' && notice.targetType === 'asset' && notice.targetId && isUuid(notice.targetId)) {
      await tx.update(assetLibraryItems).set({ takenDownAt: null, takedownReason: null }).where(eq(assetLibraryItems.id, notice.targetId))
    }

    await logModeration({
      targetType: 'dmca_counter_notice',
      targetId: counter.id,
      action: `dmca_counter_${decision}`,
      reason: adminNotes ?? `${notice.caseNumber} (${decision})`,
      actorId: adminId,
      ownerId: notice.targetUserId ?? counter.userId,
    }, tx)

    return { updatedCounter, updatedNotice }
  })

  if (decision === 'forwarded') {
    const eligibleDate = outcome.updatedNotice.restoreEligibleAt?.toISOString().slice(0, 10) ?? ''
    void sendEmail(
      outcome.updatedNotice.claimantEmail,
      `DMCA Counter-Notice Received (${outcome.updatedNotice.caseNumber})`,
      `<p>We received a DMCA counter-notice for case <b>${escapeHtml(outcome.updatedNotice.caseNumber)}</b> from ${escapeHtml(outcome.updatedCounter.respondentName)} (${escapeHtml(outcome.updatedCounter.respondentEmail)}).</p>
      <p><b>Statement:</b> ${escapeHtml(outcome.updatedCounter.goodFaithStatement)}</p>
      <p>Under 17 U.S.C. § 512(g), Virvi will restore the removed material on or after <b>${escapeHtml(eligibleDate)}</b> (10–14 business days) unless you notify our copyright agent that you have filed an action seeking a court order to restrain the user from engaging in infringing activity.</p>`,
    ).catch(() => {})
  }

  const recipientUserId = outcome.updatedNotice.targetUserId ?? outcome.updatedCounter.userId
  if (decision === 'restored' && recipientUserId) {
    const msg = `Content from DMCA case ${outcome.updatedNotice.caseNumber} has been restored and the copyright strike was removed.`
    await notify(recipientUserId, 'account_warning', { reason: msg, caseNumber: outcome.updatedNotice.caseNumber })
    await emailOwner(recipientUserId, `DMCA content restored (${outcome.updatedNotice.caseNumber})`, `<p>${escapeHtml(msg)}</p>`)
  } else if (decision === 'rejected' && recipientUserId) {
    const msg = `Your counter-notice for DMCA case ${outcome.updatedNotice.caseNumber} was not accepted.${adminNotes ? ` Reason: ${adminNotes}` : ''}`
    await notify(recipientUserId, 'account_warning', { reason: msg, caseNumber: outcome.updatedNotice.caseNumber })
    await emailOwner(recipientUserId, `Update on your DMCA counter-notice (${outcome.updatedNotice.caseNumber})`, `<p>${escapeHtml(msg)}</p>`)
  }

  return outcome
}

/** Admin overview of DMCA takedown notices, counter-notices, and repeat-infringer strike totals. */
export async function listDmcaQueue() {
  const notices = await db.select().from(dmcaNotices).orderBy(desc(dmcaNotices.createdAt)).limit(200)
  const counters = await db.select().from(dmcaCounterNotices).orderBy(desc(dmcaCounterNotices.createdAt)).limit(200)
  const userIds = [...new Set([
    ...notices.map((n) => n.targetUserId),
    ...counters.map((c) => c.userId),
  ].filter((x): x is string => !!x))]

  const userRows = userIds.length
    ? await db.select({ id: users.id, displayName: users.displayName, email: users.email, suspendedAt: users.suspendedAt })
        .from(users).where(inArray(users.id, userIds))
    : []
  const userMap = new Map(userRows.map((u) => [u.id, u]))

  const strikeCounts = new Map<string, number>()
  for (const n of notices) {
    if (n.targetUserId && n.strikeActive) {
      strikeCounts.set(n.targetUserId, (strikeCounts.get(n.targetUserId) ?? 0) + 1)
    }
  }
  const caseByNoticeId = new Map(notices.map((n) => [n.id, n.caseNumber]))

  return {
    policy: dmcaPolicyInfo(),
    notices: notices.map((n) => {
      const target = n.targetUserId ? userMap.get(n.targetUserId) : null
      return {
        id: n.id,
        caseNumber: n.caseNumber,
        status: n.status,
        claimantName: n.claimantName,
        claimantOrganization: n.claimantOrganization,
        claimantEmail: n.claimantEmail,
        claimantPhone: n.claimantPhone,
        claimantAddress: n.claimantAddress,
        workDescription: n.workDescription,
        workUrl: n.workUrl,
        infringingUrls: n.infringingUrls,
        signature: n.signature,
        targetType: n.targetType,
        targetId: n.targetId,
        targetUser: target ? {
          id: target.id,
          displayName: target.displayName,
          email: target.email,
          suspended: !!target.suspendedAt,
          activeStrikes: strikeCounts.get(target.id) ?? 0,
        } : null,
        strikeActive: n.strikeActive,
        adminNotes: n.adminNotes,
        reviewedAt: n.reviewedAt?.toISOString() ?? null,
        restoreEligibleAt: n.restoreEligibleAt?.toISOString() ?? null,
        createdAt: n.createdAt.toISOString(),
      }
    }),
    counterNotices: counters.map((c) => ({
      id: c.id,
      noticeId: c.noticeId,
      caseNumber: caseByNoticeId.get(c.noticeId) ?? null,
      status: c.status,
      respondentName: c.respondentName,
      respondentEmail: c.respondentEmail,
      respondentPhone: c.respondentPhone,
      respondentAddress: c.respondentAddress,
      removedMaterialDescription: c.removedMaterialDescription,
      goodFaithStatement: c.goodFaithStatement,
      signature: c.signature,
      adminNotes: c.adminNotes,
      forwardedAt: c.forwardedAt?.toISOString() ?? null,
      resolvedAt: c.resolvedAt?.toISOString() ?? null,
      createdAt: c.createdAt.toISOString(),
    })),
  }
}
