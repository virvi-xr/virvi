import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { isAdminRequest } from '../auth/admin.js'
import { config } from '../config.js'
import { authenticate } from '../middleware/auth.js'
import { creditBalance } from '../studio/credit.js'
import { contractsChainClient } from '../contracts/chain-client.js'
import { SPLIT_CHAIN_META, SPLIT_CHAINS } from '../contracts/chains.js'
import {
  checkoutAndDeploySplit,
  retryPaidSplitDeployment,
  splitDeployQuote,
  type SplitPayMethod,
} from '../contracts/payments.js'
import { resolveSplitRecipientInput } from '../contracts/resolver.js'
import {
  addContractShareForUser,
  createDraftSplit,
  deleteDraftSplitForUser,
  enableContractShareLinkForUser,
  getContractChainStateForUser,
  getContractDetailForUser,
  getPublicSharedContract,
  listContractSharesForUser,
  listContractsForUser,
  prepareMutableSplitUpdateForUser,
  recommendCollaboratorsForWallets,
  removeContractShareForUser,
  revokeContractShareLinkForUser,
  syncMutableSplitUpdateForUser,
  updateContractSettingsForUser,
} from '../contracts/service.js'
import { ContractsError } from '../contracts/validation.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Contracts & Revenue-Sharing Split routes (LIV-164).
 * All endpoints require a full signed-in account (no trials or scene passes).
 */
export default async function contractsRoutes(app: FastifyInstance) {
  app.addHook('onSend', async (_request, reply, payload) => {
    if (!reply.getHeader('Cache-Control')) reply.header('Cache-Control', 'private, no-store')
    return payload
  })

  const guard = async (request: FastifyRequest, reply: FastifyReply) => {
    const u = request.user
    if (u.kind !== 'account' || u.trial || u.guest || u.via || u.viaApiKey || u.readOnlyKey) {
      return reply.status(403).send({ error: 'account_required', message: 'Sign in with a full Virvi account to manage contracts.' })
    }
  }
  const pre = { preHandler: [authenticate, guard] }

  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof ContractsError) {
      return reply.status(err.status).send({ error: err.code, message: err.message, ...(err.extra ?? {}) })
    }
    throw err
  }

  // Config, supported chains, pricing & user credit balance
  app.get('/api/contracts/config', pre, async (request) => {
    const isAdmin = await isAdminRequest(request)
    const creditCents = await creditBalance(request.user.id)
    const deployerReady = contractsChainClient().isDeployerConfigured()
    const chains = SPLIT_CHAINS.filter((c) => !SPLIT_CHAIN_META[c].testnet || isAdmin).map((c) => {
      const meta = SPLIT_CHAIN_META[c]
      return {
        ...meta,
        quote: splitDeployQuote(c),
      }
    })
    return {
      deployerReady,
      cardCheckoutEnabled: Boolean(config.billingEnabled && config.stripeSecretKey),
      isAdmin,
      creditCents,
      virviFeePercent: 0,
      protocol: '0xsplits-v2.2-push',
      chains,
    }
  })

  // Resolve a 0x wallet, Decentraland name (.dcl.eth), or ENS name (.eth)
  app.post(
    '/api/contracts/resolve-recipient',
    { ...pre, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (request, reply) => {
    try {
      const body = (request.body ?? {}) as { input?: unknown }
      const resolved = await resolveSplitRecipientInput(body.input)
      return reply.send(resolved)
    } catch (err) {
      return fail(reply, err)
    }
  })

  // List user's created split contracts + splits where user is a recipient
  app.get('/api/contracts', pre, async (request, reply) => {
    try {
      return reply.send(await listContractsForUser(request.user.id))
    } catch (err) {
      return fail(reply, err)
    }
  })

  // Create a validated draft split or pay-back-then-split waterfall contract (2-50 recipients summing to 100.00%)
  app.post('/api/contracts/splits', pre, async (request, reply) => {
    try {
      const body = (request.body ?? {}) as {
        kind?: unknown
        name?: unknown
        description?: unknown
        chain?: unknown
        recipients?: unknown
        waterfall?: unknown
        autoDistribute?: unknown
        isMutable?: unknown
        controller?: unknown
      }
      const created = await createDraftSplit(
        request.user.id,
        {
          kind: body.kind,
          name: body.name,
          description: body.description,
          chain: body.chain,
          recipients: body.recipients,
          waterfall: body.waterfall,
          autoDistribute: body.autoDistribute,
          isMutable: body.isMutable,
          controller: body.controller,
        },
        await isAdminRequest(request),
      )
      return reply.status(201).send({ contract: created })
    } catch (err) {
      return fail(reply, err)
    }
  })

  // Get a single split contract (owner or listed recipient)
  app.get<{ Params: { contractId: string } }>('/api/contracts/splits/:contractId', pre, async (request, reply) => {
    if (!UUID_RE.test(request.params.contractId)) {
      return reply.status(404).send({ error: 'contract_not_found', message: 'Split contract not found.' })
    }
    try {
      const contract = await getContractDetailForUser(request.params.contractId, request.user.id)
      return reply.send({ contract })
    } catch (err) {
      return fail(reply, err)
    }
  })

  // Live on-chain balances, distribute calldata, and incoming/outgoing payout history
  app.get<{
    Params: { contractId: string }
    Querystring: { token?: string; distributor?: string }
  }>('/api/contracts/splits/:contractId/chain', { ...pre, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (request, reply) => {
    if (!UUID_RE.test(request.params.contractId)) {
      return reply.status(404).send({ error: 'contract_not_found', message: 'Split contract not found.' })
    }
    try {
      const chainState = await getContractChainStateForUser(
        request.params.contractId,
        request.user.id,
        request.query.token,
        request.query.distributor,
      )
      return reply.send(chainState)
    } catch (err) {
      return fail(reply, err)
    }
  })

  // Pay ($9 via card/credit or free Base Sepolia testnet) & deploy immutable 0xSplits v2.2 PushSplit
  app.post<{
    Params: { contractId: string }
    Body: { method?: unknown; confirmImmutable?: unknown }
  }>('/api/contracts/splits/:contractId/checkout', { ...pre, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (request, reply) => {
    if (!UUID_RE.test(request.params.contractId)) {
      return reply.status(404).send({ error: 'contract_not_found', message: 'Split contract not found.' })
    }
    try {
      const body = (request.body ?? {}) as { method?: unknown; confirmImmutable?: unknown }
      if (body.confirmImmutable !== true) {
        throw new ContractsError(
          400,
          'immutable_confirmation_required',
          'Confirm that you understand recipients and percentages can never be changed after deployment.',
        )
      }
      if (body.method !== 'card' && body.method !== 'credit' && body.method !== 'admin') {
        throw new ContractsError(
          400,
          'invalid_payment_method',
          'Payment method must be card, credit, or admin.',
        )
      }
      const method: SplitPayMethod = body.method
      const result = await checkoutAndDeploySplit(
        request.params.contractId,
        {
          id: request.user.id,
          email: request.user.email ?? null,
          admin: await isAdminRequest(request),
        },
        method,
      )
      return reply.send(result)
    } catch (err) {
      return fail(reply, err)
    }
  })

  // Retry on-chain deployment if a paid contract hit a transient RPC error
  app.post<{ Params: { contractId: string } }>(
    '/api/contracts/splits/:contractId/retry-deploy',
    { ...pre, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request, reply) => {
    if (!UUID_RE.test(request.params.contractId)) {
      return reply.status(404).send({ error: 'contract_not_found', message: 'Split contract not found.' })
    }
    try {
      const deployed = await retryPaidSplitDeployment(request.params.contractId, request.user.id)
      return reply.send({ deployed: true, ...deployed })
    } catch (err) {
      return fail(reply, err)
    }
  })

  // Update owner-controlled runtime settings (e.g., Auto-Distribute toggle)
  app.patch<{ Params: { contractId: string } }>('/api/contracts/splits/:contractId/settings', pre, async (request, reply) => {
    if (!UUID_RE.test(request.params.contractId)) {
      return reply.status(404).send({ error: 'contract_not_found', message: 'Split contract not found.' })
    }
    try {
      const body = (request.body ?? {}) as { autoDistribute?: unknown }
      const contract = await updateContractSettingsForUser(request.params.contractId, request.user.id, body)
      return reply.send({ contract })
    } catch (err) {
      return fail(reply, err)
    }
  })

  // Delete an unpaid draft split contract
  app.delete<{ Params: { contractId: string } }>('/api/contracts/splits/:contractId', pre, async (request, reply) => {
    if (!UUID_RE.test(request.params.contractId)) {
      return reply.status(404).send({ error: 'contract_not_found', message: 'Split contract not found.' })
    }
    try {
      await deleteDraftSplitForUser(request.params.contractId, request.user.id)
      return reply.status(204).send()
    } catch (err) {
      return fail(reply, err)
    }
  })

  // Live collaborator recommendations from entered beneficiary wallets (usable in draft builder & detail panel)
  app.post('/api/contracts/share-recommendations', {
    ...pre,
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
  }, async (request, reply) => {
    try {
      const body = (request.body ?? {}) as { wallets?: unknown }
      const rawList = Array.isArray(body.wallets) ? body.wallets.slice(0, 50) : []
      const normalized = rawList
        .map((item) => {
          if (typeof item === 'string') return { address: item }
          if (item && typeof item === 'object' && typeof (item as { address?: unknown }).address === 'string') {
            const o = item as { address: string; inputLabel?: string; percentBps?: number; isPaybackRecipient?: boolean }
            return {
              address: o.address,
              inputLabel: o.inputLabel,
              percentBps: typeof o.percentBps === 'number' ? o.percentBps : null,
              isPaybackRecipient: Boolean(o.isPaybackRecipient),
            }
          }
          return null
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)
      const recommendations = await recommendCollaboratorsForWallets(normalized, {
        excludeUserIds: new Set([request.user.id]),
      })
      return reply.send({ recommendations })
    } catch (err) {
      return fail(reply, err)
    }
  })

  // List shared collaborators & beneficiary-wallet recommendations for a contract
  app.get<{ Params: { contractId: string } }>('/api/contracts/splits/:contractId/shares', pre, async (request, reply) => {
    if (!UUID_RE.test(request.params.contractId)) {
      return reply.status(404).send({ error: 'contract_not_found', message: 'Split contract not found.' })
    }
    try {
      return reply.send(await listContractSharesForUser(request.params.contractId, request.user.id))
    } catch (err) {
      return fail(reply, err)
    }
  })

  // Share access to a contract's details & distribution controls with another Virvi user
  app.post<{ Params: { contractId: string } }>(
    '/api/contracts/splits/:contractId/shares',
    { ...pre, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (request, reply) => {
    if (!UUID_RE.test(request.params.contractId)) {
      return reply.status(404).send({ error: 'contract_not_found', message: 'Split contract not found.' })
    }
    try {
      const body = (request.body ?? {}) as { userId?: unknown; identifier?: unknown; role?: unknown; matchedWallet?: unknown }
      const share = await addContractShareForUser(request.params.contractId, request.user.id, body)
      return reply.status(201).send({ share })
    } catch (err) {
      return fail(reply, err)
    }
  })

  // Revoke a collaborator's shared access to a contract
  app.delete<{ Params: { contractId: string; targetUserId: string } }>(
    '/api/contracts/splits/:contractId/shares/:targetUserId',
    pre,
    async (request, reply) => {
      if (!UUID_RE.test(request.params.contractId) || !UUID_RE.test(request.params.targetUserId)) {
        return reply.status(404).send({ error: 'contract_not_found', message: 'Share not found.' })
      }
      try {
        await removeContractShareForUser(request.params.contractId, request.user.id, request.params.targetUserId)
        return reply.status(204).send()
      } catch (err) {
        return fail(reply, err)
      }
    },
  )

  // Prepare PushSplit.updateSplit(newSplit) calldata for a deployed Mutable Studio Split
  app.post<{ Params: { contractId: string } }>(
    '/api/contracts/splits/:contractId/update-split/prepare',
    pre,
    async (request, reply) => {
      if (!UUID_RE.test(request.params.contractId)) {
        return reply.status(404).send({ error: 'contract_not_found', message: 'Split contract not found.' })
      }
      try {
        const body = (request.body ?? {}) as { recipients?: unknown }
        const prepared = await prepareMutableSplitUpdateForUser(
          request.params.contractId,
          request.user.id,
          body.recipients,
        )
        return reply.send(prepared)
      } catch (err) {
        return fail(reply, err)
      }
    },
  )

  // Verify live on-chain splitHash() matches submitted recipients and sync Virvi's stored recipients
  app.post<{ Params: { contractId: string } }>(
    '/api/contracts/splits/:contractId/update-split/sync',
    { ...pre, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.contractId)) {
        return reply.status(404).send({ error: 'contract_not_found', message: 'Split contract not found.' })
      }
      try {
        const body = (request.body ?? {}) as { recipients?: unknown }
        const contract = await syncMutableSplitUpdateForUser(
          request.params.contractId,
          request.user.id,
          body.recipients,
        )
        return reply.send({ contract })
      } catch (err) {
        return fail(reply, err)
      }
    },
  )

  // Enable, change role, or rotate a contract's revocable public share link (owner-only)
  app.post<{ Params: { contractId: string } }>(
    '/api/contracts/splits/:contractId/share-link',
    pre,
    async (request, reply) => {
      if (!UUID_RE.test(request.params.contractId)) {
        return reply.status(404).send({ error: 'contract_not_found', message: 'Split contract not found.' })
      }
      try {
        const body = (request.body ?? {}) as { role?: unknown; rotate?: unknown }
        const shareLink = await enableContractShareLinkForUser(request.params.contractId, request.user.id, body)
        return reply.send({ shareLink })
      } catch (err) {
        return fail(reply, err)
      }
    },
  )

  // Revoke a contract's public share link (owner-only)
  app.delete<{ Params: { contractId: string } }>(
    '/api/contracts/splits/:contractId/share-link',
    pre,
    async (request, reply) => {
      if (!UUID_RE.test(request.params.contractId)) {
        return reply.status(404).send({ error: 'contract_not_found', message: 'Split contract not found.' })
      }
      try {
        await revokeContractShareLinkForUser(request.params.contractId, request.user.id)
        return reply.status(204).send()
      } catch (err) {
        return fail(reply, err)
      }
    },
  )

  // Public (unauthenticated) contract view via revocable share token (/contracts/share?t=<token>)
  app.get<{
    Params: { token: string }
    Querystring: { token?: string; distributor?: string }
  }>(
    '/api/contracts/public/share/:token',
    { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (request, reply) => {
      try {
        const data = await getPublicSharedContract(
          request.params.token,
          request.query.token,
          request.query.distributor,
        )
        return reply.header('cache-control', 'no-store').send(data)
      } catch (err) {
        return fail(reply, err)
      }
    },
  )
}
