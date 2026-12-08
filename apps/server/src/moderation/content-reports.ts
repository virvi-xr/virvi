import { createHash } from 'crypto'
import { and, desc, eq, inArray, isNull } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { ads, contentReports, mediaAssets, scenes, users, venues } from '../db/schema.js'
import { isUuid } from '../auth/scene-from.js'
import { emailOwner, escapeHtml, logModeration, oneLine } from '../library/moderation-log.js'
import { notify } from '../notifications/notifications.js'

/**
 * Unified content reporting & automated upload screening for scenes, ads, and media (LIV-34).
 * Extends the existing moderation log (`moderation_actions`) and admin moderation queue.
 */
export const CONTENT_REPORT_REASONS = [
  'inappropriate',
  'spam',
  'harassment',
  'illegal',
  'copyright',
  'misleading',
  'other',
] as const

export type ContentReportReason = (typeof CONTENT_REPORT_REASONS)[number]
export type ContentReportTargetType = 'scene' | 'ad' | 'media'
export type ContentReportDecision = 'dismiss' | 'hide' | 'remove' | 'warn'

export const isContentReportReason = (v: unknown): v is ContentReportReason =>
  typeof v === 'string' && (CONTENT_REPORT_REASONS as readonly string[]).includes(v)

export const isContentReportDecision = (v: unknown): v is ContentReportDecision =>
  v === 'dismiss' || v === 'hide' || v === 'remove' || v === 'warn'

export class ContentReportError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message)
  }
}

export function hashReporterIp(ip: string): string {
  return `ip:${createHash('sha256').update(ip || 'unknown').digest('hex').slice(0, 24)}`
}

// Deterministic automated upload safety patterns (severe illegal/CSAM/malware/phishing spoofing markers).
const AUTO_FLAG_PATTERNS: Array<{ code: string; re: RegExp }> = [
  { code: 'executable_spoof', re: /\.(exe|bat|cmd|scr|msi|ps1|sh)\.(png|jpg|jpeg|webp|mp4|webm)$/i },
  { code: 'phishing_lure', re: /\b(seed[-_\s]?phrase|wallet[-_\s]?drainer|claim[-_\s]?free[-_\s]?eth|private[-_\s]?key[-_\s]?steal)\b/i },
  { code: 'severe_abuse_keyword', re: /\b(csam|child[-_\s]?porn|terrorist[-_\s]?propaganda)\b/i },
]

export interface UploadScreenVerdict {
  flagged: boolean
  reasons: string[]
}

/** Deterministic automated screening on media upload filename & metadata (plus optional external moderation webhook). */
export function screenUploadDeterministic(input: {
  filename: string
  contentType: string
  metadata?: Record<string, unknown> | null
}): UploadScreenVerdict {
  const haystack = [
    input.filename,
    typeof input.metadata?.prompt === 'string' ? input.metadata.prompt : '',
    typeof input.metadata?.altText === 'string' ? input.metadata.altText : '',
  ]
    .filter(Boolean)
    .join(' ')

  const reasons: string[] = []
  for (const rule of AUTO_FLAG_PATTERNS) {
    if (rule.re.test(haystack)) reasons.push(rule.code)
  }
  return { flagged: reasons.length > 0, reasons }
}

/** Runs automated screening on a stored media asset and opens a moderation queue item if flagged. Never throws. */
export async function screenAndFlagMediaUpload(asset: {
  id: string
  ownerId: string
  filename: string
  contentType: string
  publicUrl: string | null
  metadata: unknown
}): Promise<UploadScreenVerdict> {
  const meta = asset.metadata && typeof asset.metadata === 'object' && !Array.isArray(asset.metadata)
    ? (asset.metadata as Record<string, unknown>)
    : null
  const verdict = screenUploadDeterministic({
    filename: asset.filename,
    contentType: asset.contentType,
    metadata: meta,
  })

  // Optional external image/content moderation webhook (configured via env; fails open on timeout)
  const webhookUrl = process.env.MODERATION_WEBHOOK_URL?.trim()
  if (!verdict.flagged && webhookUrl && asset.publicUrl) {
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 3000)
      const res = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          assetId: asset.id,
          filename: asset.filename,
          contentType: asset.contentType,
          url: asset.publicUrl,
        }),
        signal: controller.signal,
      }).finally(() => clearTimeout(timer))
      if (res.ok) {
        const body = (await res.json().catch(() => ({}))) as { flagged?: boolean; categories?: string[] }
        if (body.flagged) {
          verdict.flagged = true
          verdict.reasons.push(...(Array.isArray(body.categories) && body.categories.length ? body.categories.slice(0, 5) : ['external_provider_flag']))
        }
      }
    } catch {
      // Fail open on external network error so uploads aren't disrupted
    }
  }

  if (verdict.flagged) {
    try {
      await db
        .insert(contentReports)
        .values({
          targetType: 'media',
          targetId: asset.id,
          targetName: asset.filename.slice(0, 120),
          ownerId: asset.ownerId,
          reporterId: null,
          reporterKey: 'automated',
          source: 'automated',
          reason: 'automated_flag',
          details: `Automated upload screening flagged: ${verdict.reasons.join(', ')}`,
          status: 'open',
        })
        .onConflictDoNothing()
    } catch (err) {
      console.error('[moderation] failed to record automated upload flag:', err instanceof Error ? err.message : err)
    }
  }

  return verdict
}

export async function createContentReport(input: {
  targetType: 'scene' | 'ad'
  targetId: string
  reporterId: string | null
  reporterKey: string
  reason: unknown
  details?: unknown
}) {
  if (!isUuid(input.targetId)) {
    throw new ContentReportError(404, 'target_not_found', `${input.targetType === 'scene' ? 'Scene' : 'Ad'} not found.`)
  }
  if (!isContentReportReason(input.reason)) {
    throw new ContentReportError(
      400,
      'invalid_reason',
      `Reason must be one of: ${CONTENT_REPORT_REASONS.join(', ')}.`,
    )
  }
  const details = typeof input.details === 'string' && input.details.trim() ? input.details.trim().slice(0, 1000) : null

  let targetName = ''
  let ownerId: string | null = null

  if (input.targetType === 'scene') {
    const [sc] = await db
      .select({ id: scenes.id, name: scenes.name, ownerId: scenes.ownerId, deletedAt: scenes.deletedAt })
      .from(scenes)
      .where(and(eq(scenes.id, input.targetId), isNull(scenes.deletedAt)))
      .limit(1)
    if (!sc) throw new ContentReportError(404, 'target_not_found', 'Scene not found.')
    targetName = sc.name
    ownerId = sc.ownerId
  } else {
    const [ad] = await db
      .select({ id: ads.id, name: ads.name, createdBy: ads.createdBy })
      .from(ads)
      .where(eq(ads.id, input.targetId))
      .limit(1)
    if (!ad) throw new ContentReportError(404, 'target_not_found', 'Ad not found.')
    targetName = ad.name
    ownerId = ad.createdBy
  }

  const inserted = await db
    .insert(contentReports)
    .values({
      targetType: input.targetType,
      targetId: input.targetId,
      targetName: targetName.slice(0, 120),
      ownerId,
      reporterId: input.reporterId,
      reporterKey: input.reporterKey,
      source: 'user',
      reason: input.reason,
      details,
      status: 'open',
    })
    .onConflictDoNothing()
    .returning()

  if (inserted.length > 0) {
    return { report: inserted[0], duplicate: false }
  }

  const [existing] = await db
    .select()
    .from(contentReports)
    .where(
      and(
        eq(contentReports.targetType, input.targetType),
        eq(contentReports.targetId, input.targetId),
        eq(contentReports.reporterKey, input.reporterKey),
        eq(contentReports.status, 'open'),
      ),
    )
    .limit(1)

  return { report: existing, duplicate: true }
}

export async function listOpenContentReports() {
  const rows = await db
    .select()
    .from(contentReports)
    .where(eq(contentReports.status, 'open'))
    .orderBy(desc(contentReports.createdAt))
    .limit(100)

  const userIds = [...new Set(rows.flatMap((r) => [r.ownerId, r.reporterId]).filter((id): id is string => !!id))]
  const userRows = userIds.length
    ? await db.select({ id: users.id, displayName: users.displayName }).from(users).where(inArray(users.id, userIds))
    : []
  const names = new Map(userRows.map((u) => [u.id, u.displayName]))

  return rows.map((r) => ({
    id: r.id,
    targetType: r.targetType,
    targetId: r.targetId,
    targetName: r.targetName,
    ownerId: r.ownerId,
    ownerName: r.ownerId ? (names.get(r.ownerId) ?? null) : null,
    reporterName: r.source === 'automated' ? 'Automated screening' : r.reporterId ? (names.get(r.reporterId) ?? 'User') : 'Visitor',
    source: r.source,
    reason: r.reason,
    details: r.details,
    status: r.status,
    createdAt: r.createdAt.toISOString(),
  }))
}

export async function resolveContentReport(
  reportId: string,
  decision: ContentReportDecision,
  note: string | null,
  actorId: string,
) {
  if (!isUuid(reportId)) throw new ContentReportError(404, 'report_not_found', 'Content report not found.')
  const [report] = await db.select().from(contentReports).where(eq(contentReports.id, reportId)).limit(1)
  if (!report) throw new ContentReportError(404, 'report_not_found', 'Content report not found.')
  if (report.status !== 'open') {
    throw new ContentReportError(409, 'already_resolved', 'This report has already been resolved.')
  }

  const cleanNote = note?.trim() ? note.trim().slice(0, 1000) : null
  const reasonText = cleanNote || report.reason
  const now = new Date()

  const statusByDecision: Record<ContentReportDecision, 'dismissed' | 'hidden' | 'removed' | 'warned'> = {
    dismiss: 'dismissed',
    hide: 'hidden',
    remove: 'removed',
    warn: 'warned',
  }

  // Apply target-specific enforcement
  if (decision === 'hide' || decision === 'remove') {
    if (report.targetType === 'ad' && isUuid(report.targetId)) {
      await db
        .update(ads)
        .set({
          status: 'paused',
          ...(decision === 'remove' ? { reviewStatus: 'rejected', reviewReason: reasonText } : {}),
          updatedAt: now,
        })
        .where(eq(ads.id, report.targetId))
    } else if (report.targetType === 'scene' && isUuid(report.targetId)) {
      await db.update(venues).set({ isListed: false, updatedAt: now }).where(eq(venues.sceneId, report.targetId))
    } else if (report.targetType === 'media' && isUuid(report.targetId)) {
      if (decision === 'remove') {
        await db
          .update(mediaAssets)
          .set({ status: 'failed', error: `Removed by moderation: ${reasonText}` })
          .where(eq(mediaAssets.id, report.targetId))
      } else {
        const [m] = await db.select({ metadata: mediaAssets.metadata }).from(mediaAssets).where(eq(mediaAssets.id, report.targetId)).limit(1)
        const base = m?.metadata && typeof m.metadata === 'object' && !Array.isArray(m.metadata) ? (m.metadata as Record<string, unknown>) : {}
        await db.update(mediaAssets).set({ metadata: { ...base, moderationHidden: true } }).where(eq(mediaAssets.id, report.targetId))
      }
    }
  }

  // Update the report row
  const [updated] = await db
    .update(contentReports)
    .set({
      status: statusByDecision[decision],
      resolutionNote: cleanNote,
      resolvedBy: actorId,
      resolvedAt: now,
    })
    .where(eq(contentReports.id, report.id))
    .returning()

  // Audit log (LIV-34)
  await logModeration({
    targetType: report.targetType,
    targetId: report.targetId,
    action: decision === 'dismiss' ? 'report_dismiss' : decision,
    reason: reasonText,
    actorId,
    ownerId: report.ownerId,
  })

  // Notify content owner when hidden, removed, or warned
  if (report.ownerId && (decision === 'hide' || decision === 'remove' || decision === 'warn')) {
    const label = report.targetName || report.targetType
    await notify(report.ownerId, 'account_warning', {
      targetType: report.targetType,
      targetId: report.targetId,
      assetName: label,
      reason: `${decision.toUpperCase()}: ${reasonText}`,
    })
    await emailOwner(
      report.ownerId,
      `Virvi moderation update: ${oneLine(label)}`,
      `<p>Virvi moderation took action (<b>${escapeHtml(decision)}</b>) on <b>${escapeHtml(label)}</b>.</p>
       <p>Reason: ${escapeHtml(reasonText)}</p>
       <p>If you believe this was a mistake, reply to support or contact Virvi moderation to appeal.</p>`,
    )
  }

  return updated
}
