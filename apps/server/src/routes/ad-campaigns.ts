/**
 * Self-serve Ad Campaign Buying & Public Inventory Routes (LIV-25 Step 3).
 *
 * Public:
 *   GET  /api/ads/inventory                 — Live network stats, venue CPMs, and public space catalog
 *
 * Authenticated (interactive account session):
 *   GET  /api/ads/campaigns                 — List buyer's campaigns with live 4-level delivery reports
 *   POST /api/ads/campaigns                 — Create a campaign & launch Stripe Checkout
 *   POST /api/ads/campaigns/:id/pause       — Pause an owned campaign
 *   POST /api/ads/campaigns/:id/resume      — Resume an owned campaign
 */

import type { FastifyInstance, FastifyReply } from 'fastify'
import { authenticate } from '../middleware/auth.js'
import {
  AdCampaignError,
  createAdCampaignCheckout,
  getPublicAdInventory,
  listBuyerCampaigns,
  setBuyerCampaignPaused,
  type CreateAdCampaignInput,
} from '../ads/campaigns.js'

function handleCampaignError(reply: FastifyReply, err: unknown) {
  if (err instanceof AdCampaignError) {
    return reply.status(err.status).send({ error: err.code, message: err.message })
  }
  throw err
}

export default async function adCampaignRoutes(app: FastifyInstance) {
  const requireAccount = async (
    request: { user?: { kind?: string; trial?: boolean; guest?: boolean } },
    reply: FastifyReply,
  ) => {
    const u = request.user
    if (!u || u.kind !== 'account' || u.trial || u.guest) {
      return reply.status(403).send({
        error: 'account_required',
        message: 'Sign in with a Virvi account or API key to view or manage ad campaigns.',
      })
    }
  }

  const requireWritableAccount = async (
    request: { user?: { kind?: string; trial?: boolean; guest?: boolean; readOnlyKey?: boolean } },
    reply: FastifyReply,
  ) => {
    const u = request.user
    if (!u || u.kind !== 'account' || u.trial || u.guest) {
      return reply.status(403).send({
        error: 'account_required',
        message: 'Sign in with a Virvi account or full API key to launch or manage ad campaigns.',
      })
    }
    if (u.readOnlyKey) {
      return reply.status(403).send({
        error: 'read_only_key',
        message: 'A read-only API key cannot create or modify ad campaigns.',
      })
    }
  }

  // Public live network inventory & rate card for /advertise (no private owner data)
  app.get('/api/ads/inventory', async (_request, reply) => {
    reply.header('Cache-Control', 'public, max-age=120')
    return reply.send({ inventory: await getPublicAdInventory() })
  })

  // Buyer's campaigns + live 4-level delivery reports
  app.get(
    '/api/ads/campaigns',
    {
      preHandler: [authenticate, requireAccount],
      config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      try {
        return reply.send({ campaigns: await listBuyerCampaigns(request.user.id) })
      } catch (err) {
        return handleCampaignError(reply, err)
      }
    },
  )

  // Launch a self-serve campaign draft & Stripe Checkout URL (human still pays in browser)
  app.post<{ Body: CreateAdCampaignInput }>(
    '/api/ads/campaigns',
    {
      preHandler: [authenticate, requireWritableAccount],
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      try {
        const checkout = await createAdCampaignCheckout(request.user.id, request.body ?? {})
        return reply.status(201).send(checkout)
      } catch (err) {
        return handleCampaignError(reply, err)
      }
    },
  )

  // Pause an owned campaign
  app.post<{ Params: { id: string } }>(
    '/api/ads/campaigns/:id/pause',
    {
      preHandler: [authenticate, requireWritableAccount],
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      try {
        const campaign = await setBuyerCampaignPaused(request.params.id, request.user.id, true)
        return reply.send({ campaign })
      } catch (err) {
        return handleCampaignError(reply, err)
      }
    },
  )

  // Resume an owned campaign
  app.post<{ Params: { id: string } }>(
    '/api/ads/campaigns/:id/resume',
    {
      preHandler: [authenticate, requireWritableAccount],
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      try {
        const campaign = await setBuyerCampaignPaused(request.params.id, request.user.id, false)
        return reply.send({ campaign })
      } catch (err) {
        return handleCampaignError(reply, err)
      }
    },
  )
}
