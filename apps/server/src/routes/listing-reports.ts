import type { FastifyInstance } from 'fastify'
import { createHash, hkdfSync } from 'node:crypto'
import { and, desc, eq } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { events, listingReports, whatsOnHidden } from '../db/schema.js'
import { authenticate } from '../middleware/auth.js'
import { requireAdmin } from '../auth/admin.js'
import { config } from '../config.js'
import { isUuid } from '../auth/scene-from.js'
import { logModeration } from '../library/moderation-log.js'
import { notify } from '../notifications/notifications.js'
import { clearPublicEventsCache, publicEvent } from './public-events.js'

/**
 * LIV-34: reporting a What's on listing, and a site admin acting on it.
 * POST /api/public/events/:id/report — anyone, signed in or not; one open report per listing per network.
 * GET /api/admin/listing-reports — open reports, and what's hidden; POST …/:id/hide (with a reason the owner sees) or
 * …/:id/dismiss; POST /api/admin/whats-on/:listingId/unhide. Every decision goes in the moderation log, and the owner
 * of a hidden Virvi event is told why.
 */
export const LISTING_REPORT_REASONS = ['offensive', 'spam', 'misleading', 'private_info', 'copyright', 'other'] as const

/** A keyed hash of the reporter's network: enough to stop one network piling reports on, never their address. */
export function reporterHash(ip: string | undefined): string {
  const key = Buffer.from(hkdfSync('sha256', config.jwtSecret, 'virvi', 'listing-reporter-v1', 32))
  return createHash('sha256').update(key).update(ip ?? 'unknown').digest('hex')
}

const DISALLOWED_CONTROL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/

export default async function listingReportRoutes(app: FastifyInstance) {
  app.post<{ Params: { id: string }; Body: { reason?: unknown; details?: unknown } }>(
    '/api/public/events/:id/report',
    { config: { rateLimit: { max: 5, timeWindow: '1 hour' } } },
    async (request, reply) => {
      if (!request.params.id || request.params.id.length > 128) {
        return reply.status(404).send({ error: 'not_found', message: "That event isn't listed, or has gone." })
      }
      const listing = await publicEvent(request.params.id)
      if (!listing) return reply.status(404).send({ error: 'not_found', message: "That event isn't listed, or has gone." })
      const reason = request.body?.reason
      if (typeof reason !== 'string' || !(LISTING_REPORT_REASONS as readonly string[]).includes(reason)) {
        return reply.status(400).send({ error: 'bad_reason', message: 'Choose why you are reporting it.' })
      }
      const raw = typeof request.body?.details === 'string' ? request.body.details.trim() : ''
      if (DISALLOWED_CONTROL_RE.test(raw)) return reply.status(400).send({ error: 'bad_details', message: 'Invalid characters in details.' })
      if (raw.length > 1000) return reply.status(400).send({ error: 'too_long', message: 'Keep the details under 1,000 characters.' })
      if (reason === 'other' && !raw) return reply.status(400).send({ error: 'details_needed', message: 'Say what is wrong with it.' })
      // A second report from the same network while one is open says thanks, and adds nothing
      await db.insert(listingReports).values({ listingId: listing.id, title: listing.title.slice(0, 300), reason, details: raw || null, reporterHash: reporterHash(request.ip) })
        .onConflictDoNothing()
      return { reported: true }
    },
  )

  const admin = { preHandler: [authenticate, requireAdmin] }

  app.get('/api/admin/listing-reports', admin, async (_request, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    const open = await db.select().from(listingReports).where(eq(listingReports.status, 'open')).orderBy(desc(listingReports.createdAt)).limit(200)
    const hidden = await db.select().from(whatsOnHidden).orderBy(desc(whatsOnHidden.hiddenAt)).limit(100)
    return {
      reports: open.map((r) => ({ id: r.id, listingId: r.listingId, title: r.title, reason: r.reason, details: r.details, createdAt: r.createdAt.toISOString() })),
      hidden: hidden.map((h) => ({ listingId: h.listingId, title: h.title, reason: h.reason, hiddenAt: h.hiddenAt.toISOString() })),
    }
  })

  app.post<{ Params: { id: string }; Body: { reason?: unknown } }>('/api/admin/listing-reports/:id/hide', admin, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    if (!isUuid(request.params.id)) return reply.status(404).send({ error: 'not_found' })
    const why = typeof request.body?.reason === 'string' ? request.body.reason.trim() : ''
    if (!why || why.length > 500 || DISALLOWED_CONTROL_RE.test(why)) return reply.status(400).send({ error: 'reason_required', message: 'Say why it is hidden (up to 500 characters).' })
    const [report] = await db.select().from(listingReports).where(eq(listingReports.id, request.params.id))
    if (!report) return reply.status(404).send({ error: 'not_found' })
    const now = new Date()
    const [own] = isUuid(report.listingId)
      ? await db.select({ ownerId: events.ownerId, name: events.name }).from(events).where(eq(events.id, report.listingId))
      : []
    await db.transaction(async (tx) => {
      await tx.insert(whatsOnHidden).values({ listingId: report.listingId, title: report.title, reason: why, hiddenBy: request.user.id, hiddenAt: now })
        .onConflictDoUpdate({ target: whatsOnHidden.listingId, set: { reason: why, hiddenBy: request.user.id, hiddenAt: now } })
      // Every open report of this listing is answered by the one decision
      await tx.update(listingReports).set({ status: 'hidden', resolvedAt: now }).where(and(eq(listingReports.listingId, report.listingId), eq(listingReports.status, 'open')))
      await logModeration({ targetType: 'listing', targetId: report.listingId, action: 'hidden', reason: why, actorId: request.user.id, ownerId: own?.ownerId ?? null }, tx)
    })
    clearPublicEventsCache()
    // A Virvi event's owner is told why; it stays theirs, only off What's on
    if (own) await notify(own.ownerId, 'listing_hidden', { eventId: report.listingId, eventName: own.name, reason: why }).catch(() => {})
    return { hidden: true }
  })

  app.post<{ Params: { id: string } }>('/api/admin/listing-reports/:id/dismiss', admin, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    if (!isUuid(request.params.id)) return reply.status(404).send({ error: 'not_found' })
    const [r] = await db.update(listingReports).set({ status: 'dismissed', resolvedAt: new Date() })
      .where(and(eq(listingReports.id, request.params.id), eq(listingReports.status, 'open'))).returning()
    if (!r) return reply.status(404).send({ error: 'not_found' })
    await logModeration({ targetType: 'listing_report', targetId: r.id, action: 'dismissed', actorId: request.user.id })
    return { dismissed: true }
  })

  app.post<{ Params: { listingId: string } }>('/api/admin/whats-on/:listingId/unhide', admin, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    if (!isUuid(request.params.listingId)) return reply.status(404).send({ error: 'not_found' })
    const [h] = await db.delete(whatsOnHidden).where(eq(whatsOnHidden.listingId, request.params.listingId)).returning()
    if (!h) return reply.status(404).send({ error: 'not_found' })
    await logModeration({ targetType: 'listing', targetId: h.listingId, action: 'restored', actorId: request.user.id })
    clearPublicEventsCache()
    return { hidden: false }
  })
}
