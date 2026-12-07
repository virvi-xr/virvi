import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { authenticate } from '../middleware/auth.js'
import {
  CustomBeatContractError,
  buildContractOwnershipMessage,
  deleteCustomBeatContract,
  exportContractMetadataBundle,
  importCustomBeatContract,
  inspectExternalBeatContract,
  isCustomBeatChain,
  listCustomBeatContractsForUser,
  prepareBrandedBeatDeploy,
  registerDeployedBrandedBeat,
  updateCustomBeatContract,
  verifyCustomBeatContractDelegation,
} from '../beats/custom-contracts.js'

/**
 * Customer-owned & imported external attendance token contract routes (LIV-247 Phase 1).
 */
export default async function beatContractsRoutes(app: FastifyInstance) {
  app.addHook('onSend', async (_request, reply, payload) => {
    if (!reply.getHeader('Cache-Control')) reply.header('Cache-Control', 'private, no-store')
    return payload
  })

  const requireFullAccount = async (request: FastifyRequest, reply: FastifyReply) => {
    const u = request.user
    if (u.kind !== 'account' || u.trial || u.guest || u.via || u.viaApiKey || u.readOnlyKey) {
      return reply.status(403).send({
        error: 'account_required',
        message: 'Sign in with a full Virvi account to connect custom attendance token contracts.',
      })
    }
  }
  const pre = { preHandler: [authenticate, requireFullAccount] }
  const preRpc = {
    preHandler: [authenticate, requireFullAccount],
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
  }

  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof CustomBeatContractError) {
      return reply.status(err.status).send({ error: err.code, message: err.message })
    }
    throw err
  }

  // Live on-chain contract auto-inspector: detects ERC-1155/ERC-721, capabilities, missing traits, delegation & inventory
  app.post('/api/beats/contracts/inspect', preRpc, async (request, reply) => {
    try {
      const body = (request.body ?? {}) as Record<string, unknown>
      const chain = body.chain === undefined ? 'polygon' : body.chain
      if (!isCustomBeatChain(chain)) {
        return reply.status(400).send({ error: 'invalid_chain', message: 'Chain must be polygon, base, or polygon-amoy.' })
      }
      if (typeof body.address !== 'string' || !body.address.trim()) {
        return reply.status(400).send({ error: 'address_required', message: 'Enter a contract address (0x…).' })
      }
      const inspection = await inspectExternalBeatContract(chain, body.address, {
        tokenId: typeof body.tokenId === 'string' ? body.tokenId : null,
        vaultWallet: typeof body.vaultWallet === 'string' ? body.vaultWallet : null,
      })
      return reply.send({ inspection })
    } catch (err) {
      return fail(reply, err)
    }
  })

  // Generate deterministic EIP-191 ownership verification message for unlinked wallets
  app.post('/api/beats/contracts/ownership-challenge', preRpc, async (request, reply) => {
    try {
      const body = (request.body ?? {}) as Record<string, unknown>
      const chain = body.chain === undefined ? 'polygon' : body.chain
      if (!isCustomBeatChain(chain)) {
        return reply.status(400).send({ error: 'invalid_chain', message: 'Chain must be polygon, base, or polygon-amoy.' })
      }
      if (typeof body.address !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(body.address.trim())) {
        return reply.status(400).send({ error: 'invalid_address', message: 'Enter a valid 0x contract address.' })
      }
      const vaultWallet =
        typeof body.vaultWallet === 'string' && /^0x[0-9a-fA-F]{40}$/.test(body.vaultWallet.trim())
          ? body.vaultWallet.trim()
          : null
      const message = buildContractOwnershipMessage({
        userId: request.user.id,
        chain,
        address: body.address.trim(),
        vaultWallet,
      })
      return reply.send({ message })
    } catch (err) {
      return fail(reply, err)
    }
  })

  // Prepare constructor-encoded bytecode for 1-click customer-owned VirviBrandedBeat deployment from browser wallet
  app.post('/api/beats/contracts/deploy-prepare', preRpc, async (request, reply) => {
    try {
      const body = (request.body ?? {}) as Record<string, unknown>
      const deployment = prepareBrandedBeatDeploy(body)
      return reply.send({ deployment })
    } catch (err) {
      return fail(reply, err)
    }
  })

  // Verify and register a customer-deployed VirviBrandedBeat contract
  app.post('/api/beats/contracts/register-deployed', preRpc, async (request, reply) => {
    try {
      const body = (request.body ?? {}) as Record<string, unknown>
      const contract = await registerDeployedBrandedBeat(request.user.id, body)
      return reply.status(201).send({ contract })
    } catch (err) {
      return fail(reply, err)
    }
  })

  // List organizer's imported / branded attendance token contracts
  app.get('/api/beats/contracts', pre, async (request, reply) => {
    try {
      return reply.send(await listCustomBeatContractsForUser(request.user.id))
    } catch (err) {
      return fail(reply, err)
    }
  })

  // Import and save an external ERC-1155 / ERC-721 contract
  app.post('/api/beats/contracts', preRpc, async (request, reply) => {
    try {
      const body = (request.body ?? {}) as Record<string, unknown>
      const contract = await importCustomBeatContract(request.user.id, body)
      return reply.status(201).send({ contract })
    } catch (err) {
      return fail(reply, err)
    }
  })

  // Re-verify on-chain MINTER_ROLE or setApprovalForAll delegation & vault inventory
  app.post<{ Params: { id: string } }>('/api/beats/contracts/:id/verify-delegation', preRpc, async (request, reply) => {
    try {
      return reply.send(await verifyCustomBeatContractDelegation(request.user.id, request.params.id))
    } catch (err) {
      return fail(reply, err)
    }
  })

  // Export IPFS / self-hostable JSON metadata bundle for independent hosting (LIV-247)
  app.get<{ Params: { id: string } }>('/api/beats/contracts/:id/metadata-export', pre, async (request, reply) => {
    try {
      const bundle = await exportContractMetadataBundle(request.user.id, request.params.id)
      const safeSymbol = (bundle.contract.symbol || 'beat').replace(/[^A-Za-z0-9_-]+/g, '').slice(0, 32) || 'beat'
      return reply
        .header('cache-control', 'private, no-store')
        .header('content-disposition', `attachment; filename="virvi-contract-${safeSymbol}-metadata.json"`)
        .send(bundle)
    } catch (err) {
      return fail(reply, err)
    }
  })

  // Update fallback metadata overrides, default token ID, vault wallet, or distribution mode
  // Uses preRpc because switching to delegated_mint inspects the contract via external RPC + metadata fetch.
  app.patch<{ Params: { id: string } }>('/api/beats/contracts/:id', preRpc, async (request, reply) => {
    try {
      const body = (request.body ?? {}) as Record<string, unknown>
      const contract = await updateCustomBeatContract(request.user.id, request.params.id, body)
      return reply.send({ contract })
    } catch (err) {
      return fail(reply, err)
    }
  })

  // Remove an imported contract (blocked if attached to a live/paid BEAT)
  app.delete<{ Params: { id: string } }>('/api/beats/contracts/:id', pre, async (request, reply) => {
    try {
      await deleteCustomBeatContract(request.user.id, request.params.id)
      return reply.status(204).send()
    } catch (err) {
      return fail(reply, err)
    }
  })
}
