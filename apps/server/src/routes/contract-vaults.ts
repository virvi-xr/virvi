import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { isAdminRequest } from '../auth/admin.js'
import { authenticate } from '../middleware/auth.js'
import { ContractsError } from '../contracts/validation.js'
import {
  confirmCreatorVaultDeploy,
  createCreatorVault,
  deleteDraftCreatorVault,
  encodeVaultActionForUser,
  getCreatorVaultChainStateForUser,
  getCreatorVaultForUser,
  getPublicCreatorVault,
  listCreatorVaultsForUser,
  listPublicPrizePoolsForEvent,
} from '../contracts/vaults.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Creator Smart-Contract Vault routes:
 * - Vesting & Cancelable Streaming Retainers (VirviStreamRetainer)
 * - Auto-Swap Payout Receivers ("Receive in USDC" via Uniswap V3 SwapRouter02)
 * - Pre-Funded Event Prize Pools (VirviPrizePool)
 * - Milestone Escrows / Commissions (VirviMilestoneEscrow)
 */
export default async function contractVaultRoutes(app: FastifyInstance) {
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
  const preRpc = { preHandler: [authenticate, guard], config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }

  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof ContractsError) {
      return reply.status(err.status).send({ error: err.code, message: err.message, ...(err.extra ?? {}) })
    }
    throw err
  }

  app.get('/api/contracts/vaults', pre, async (request, reply) => {
    try {
      return reply.send(await listCreatorVaultsForUser(request.user.id))
    } catch (err) {
      return fail(reply, err)
    }
  })

  app.post('/api/contracts/vaults', pre, async (request, reply) => {
    try {
      const body = (request.body ?? {}) as Record<string, unknown>
      const vault = await createCreatorVault(request.user.id, body, await isAdminRequest(request))
      return reply.status(201).send({ vault })
    } catch (err) {
      return fail(reply, err)
    }
  })

  app.get<{ Params: { vaultId: string } }>('/api/contracts/vaults/:vaultId', pre, async (request, reply) => {
    if (!UUID_RE.test(request.params.vaultId)) {
      return reply.status(404).send({ error: 'vault_not_found', message: 'Contract vault not found.' })
    }
    try {
      const vault = await getCreatorVaultForUser(request.params.vaultId, request.user.id)
      return reply.send({ vault })
    } catch (err) {
      return fail(reply, err)
    }
  })

  app.post<{ Params: { vaultId: string } }>(
    '/api/contracts/vaults/:vaultId/confirm-deploy',
    preRpc,
    async (request, reply) => {
      if (!UUID_RE.test(request.params.vaultId)) {
        return reply.status(404).send({ error: 'vault_not_found', message: 'Contract vault not found.' })
      }
      try {
        const body = (request.body ?? {}) as { contractAddress?: unknown; txHash?: unknown }
        const vault = await confirmCreatorVaultDeploy(request.params.vaultId, request.user.id, body)
        return reply.send({ vault })
      } catch (err) {
        return fail(reply, err)
      }
    },
  )

  app.get<{ Params: { vaultId: string } }>('/api/contracts/vaults/:vaultId/chain', preRpc, async (request, reply) => {
    if (!UUID_RE.test(request.params.vaultId)) {
      return reply.status(404).send({ error: 'vault_not_found', message: 'Contract vault not found.' })
    }
    try {
      const chainState = await getCreatorVaultChainStateForUser(request.params.vaultId, request.user.id)
      return reply.send(chainState)
    } catch (err) {
      return fail(reply, err)
    }
  })

  app.post<{ Params: { vaultId: string } }>(
    '/api/contracts/vaults/:vaultId/encode-action',
    preRpc,
    async (request, reply) => {
      if (!UUID_RE.test(request.params.vaultId)) {
        return reply.status(404).send({ error: 'vault_not_found', message: 'Contract vault not found.' })
      }
      try {
        const body = (request.body ?? {}) as Record<string, unknown>
        const tx = await encodeVaultActionForUser(request.params.vaultId, request.user.id, body)
        return reply.send(tx)
      } catch (err) {
        return fail(reply, err)
      }
    },
  )

  app.delete<{ Params: { vaultId: string } }>('/api/contracts/vaults/:vaultId', pre, async (request, reply) => {
    if (!UUID_RE.test(request.params.vaultId)) {
      return reply.status(404).send({ error: 'vault_not_found', message: 'Contract vault not found.' })
    }
    try {
      await deleteDraftCreatorVault(request.params.vaultId, request.user.id)
      return reply.status(204).send()
    } catch (err) {
      return fail(reply, err)
    }
  })

  // Public (unauthenticated) verification for Event Prize Pools & shared vaults
  app.get<{ Params: { token: string } }>(
    '/api/contracts/vaults/public/:token',
    { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (request, reply) => {
      try {
        const res = await getPublicCreatorVault(request.params.token)
        return reply.header('cache-control', 'no-store').send(res)
      } catch (err) {
        return fail(reply, err)
      }
    },
  )

  // Public (unauthenticated) prize pools attached to a Virvi Event
  app.get<{ Params: { eventId: string } }>(
    '/api/contracts/vaults/by-event/:eventId',
    { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (request, reply) => {
      try {
        const pools = await listPublicPrizePoolsForEvent(request.params.eventId)
        return reply.send({ pools })
      } catch (err) {
        return fail(reply, err)
      }
    },
  )
}
