/**
 * Unified Creator Payouts, Ledger & Stripe Connect Routes (LIV-31).
 *
 * Creator routes (interactive account session only, rate-limited):
 *   GET  /api/payouts/summary              — Payout account status, balance, ledger & payout history
 *   POST /api/payouts/connect/onboard      — Start/resume Stripe Connect Express KYC + W-9/W-8 onboarding
 *   POST /api/payouts/connect/refresh      — Sync Stripe Connect verification status
 *   POST /api/payouts/connect/dashboard    — Create Stripe Express Dashboard login link
 *   POST /api/payouts/request              — Request a payout from available balance
 *
 * Admin routes (admin-only):
 *   GET  /api/admin/payouts                        — Overview of payout requests, accounts & ledger
 *   POST /api/admin/payouts/:payoutId/process      — Execute Stripe Connect transfer for a requested payout
 *   POST /api/admin/payouts/:payoutId/cancel       — Cancel a requested payout & restore creator balance
 *   POST /api/admin/payouts/accounts/:userId/hold  — Place or lift a payout hold on a creator account
 *   POST /api/admin/payouts/ledger/:entryId/reverse — Record a buyer refund or payment dispute reversal
 */

import type { FastifyInstance, FastifyReply } from 'fastify'
import { eq } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { users } from '../db/schema.js'
import { authenticate } from '../middleware/auth.js'
import { requireAdmin } from '../auth/admin.js'
import {
  PayoutError,
  cancelCreatorPayout,
  createConnectDashboardLink,
  getAdminPayoutsOverview,
  getCreatorPayoutSummary,
  processCreatorPayout,
  requestCreatorPayout,
  reverseCreatorLedgerEntry,
  setCreatorPayoutHold,
  startConnectOnboarding,
  syncConnectAccount,
} from '../payouts/service.js'

function handlePayoutError(reply: FastifyReply, err: unknown) {
  if (err instanceof PayoutError) {
    return reply.status(err.status).send({ error: err.code, message: err.message })
  }
  throw err
}

export default async function payoutRoutes(app: FastifyInstance) {
  const requireInteractiveAccount = async (
    request: { user?: { kind?: string; trial?: boolean; guest?: boolean; via?: string; viaApiKey?: boolean; readOnlyKey?: boolean } },
    reply: FastifyReply,
  ) => {
    const u = request.user
    if (!u || u.kind !== 'account' || u.trial || u.guest || u.via || u.viaApiKey || u.readOnlyKey) {
      return reply.status(403).send({
        error: 'account_required',
        message: 'Sign in with a Virvi account session to manage creator payouts.',
      })
    }
  }

  // ── Creator routes ────────────────────────────────────────────────────────

  app.get(
    '/api/payouts/summary',
    { preHandler: [authenticate, requireInteractiveAccount], config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (request, reply) => {
      try {
        return reply.send(await getCreatorPayoutSummary(request.user.id))
      } catch (err) {
        return handlePayoutError(reply, err)
      }
    },
  )

  app.post<{ Body: { country?: unknown } }>(
    '/api/payouts/connect/onboard',
    { preHandler: [authenticate, requireInteractiveAccount], config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request, reply) => {
      try {
        const [u] = await db
          .select({ email: users.email })
          .from(users)
          .where(eq(users.id, request.user.id))
          .limit(1)
        const country = typeof request.body?.country === 'string' ? request.body.country : undefined
        const result = await startConnectOnboarding(request.user.id, { email: u?.email ?? null, country })
        return reply.send({ url: result.url, onboardingStatus: result.account.onboardingStatus })
      } catch (err) {
        return handlePayoutError(reply, err)
      }
    },
  )

  app.post(
    '/api/payouts/connect/refresh',
    { preHandler: [authenticate, requireInteractiveAccount], config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (request, reply) => {
      try {
        const account = await syncConnectAccount(request.user.id)
        return reply.send({
          onboardingStatus: account.onboardingStatus,
          chargesEnabled: account.chargesEnabled,
          payoutsEnabled: account.payoutsEnabled,
          detailsSubmitted: account.detailsSubmitted,
          taxFormStatus: account.taxFormStatus,
          requirementsDue: account.requirementsDue,
        })
      } catch (err) {
        return handlePayoutError(reply, err)
      }
    },
  )

  app.post(
    '/api/payouts/connect/dashboard',
    { preHandler: [authenticate, requireInteractiveAccount], config: { rateLimit: { max: 15, timeWindow: '1 minute' } } },
    async (request, reply) => {
      try {
        return reply.send(await createConnectDashboardLink(request.user.id))
      } catch (err) {
        return handlePayoutError(reply, err)
      }
    },
  )

  app.post<{ Body: { amountCents?: unknown } }>(
    '/api/payouts/request',
    { preHandler: [authenticate, requireInteractiveAccount], config: { rateLimit: { max: 10, timeWindow: '5 minutes' } } },
    async (request, reply) => {
      try {
        const rawAmount = request.body?.amountCents
        let amountCents: number | undefined
        if (rawAmount !== undefined && rawAmount !== null && rawAmount !== '') {
          const parsed = Number(rawAmount)
          if (!Number.isFinite(parsed) || parsed <= 0) {
            return reply.status(400).send({ error: 'invalid_amount', message: 'amountCents must be a positive number.' })
          }
          amountCents = Math.round(parsed)
        }
        const result = await requestCreatorPayout(request.user.id, amountCents)
        return reply.status(201).send({
          payout: {
            id: result.payout.id,
            amountCents: result.payout.amountCents,
            currency: result.payout.currency,
            status: result.payout.status,
            receiptNumber: result.receiptNumber,
            requestedAt: result.payout.requestedAt.toISOString(),
          },
          remainingAvailableCents: result.remainingAvailableCents,
        })
      } catch (err) {
        return handlePayoutError(reply, err)
      }
    },
  )

  // ── Admin routes ──────────────────────────────────────────────────────────

  const adminOpts = {
    preHandler: [authenticate, requireAdmin],
    config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
  }

  app.get('/api/admin/payouts', adminOpts, async (_request, reply) => {
    try {
      return reply.send(await getAdminPayoutsOverview())
    } catch (err) {
      return handlePayoutError(reply, err)
    }
  })

  app.post<{ Params: { payoutId: string } }>(
    '/api/admin/payouts/:payoutId/process',
    adminOpts,
    async (request, reply) => {
      try {
        const payout = await processCreatorPayout(request.params.payoutId, request.user.id)
        return reply.send({ payout })
      } catch (err) {
        return handlePayoutError(reply, err)
      }
    },
  )

  app.post<{ Params: { payoutId: string }; Body: { reason?: unknown } }>(
    '/api/admin/payouts/:payoutId/cancel',
    adminOpts,
    async (request, reply) => {
      try {
        const reason = typeof request.body?.reason === 'string' && request.body.reason.trim()
          ? request.body.reason.trim()
          : 'Cancelled by admin'
        const payout = await cancelCreatorPayout(request.params.payoutId, request.user.id, reason)
        return reply.send({ payout })
      } catch (err) {
        return handlePayoutError(reply, err)
      }
    },
  )

  app.post<{ Params: { userId: string }; Body: { hold?: unknown; reason?: unknown } }>(
    '/api/admin/payouts/accounts/:userId/hold',
    adminOpts,
    async (request, reply) => {
      try {
        if (typeof request.body?.hold !== 'boolean') {
          return reply.status(400).send({ error: 'invalid_hold', message: 'hold must be a boolean.' })
        }
        const reason = typeof request.body?.reason === 'string' ? request.body.reason : null
        const account = await setCreatorPayoutHold(request.params.userId, request.body.hold, reason, request.user.id)
        return reply.send({ account })
      } catch (err) {
        return handlePayoutError(reply, err)
      }
    },
  )

  app.post<{ Params: { entryId: string }; Body: { kind?: unknown; reason?: unknown } }>(
    '/api/admin/payouts/ledger/:entryId/reverse',
    adminOpts,
    async (request, reply) => {
      try {
        const kind = request.body?.kind
        if (kind !== 'refund' && kind !== 'dispute') {
          return reply.status(400).send({ error: 'invalid_kind', message: 'kind must be refund or dispute.' })
        }
        const reason = typeof request.body?.reason === 'string' ? request.body.reason : ''
        const reversal = await reverseCreatorLedgerEntry(request.params.entryId, kind, reason, request.user.id)
        return reply.status(201).send({ reversal })
      } catch (err) {
        return handlePayoutError(reply, err)
      }
    },
  )
}
