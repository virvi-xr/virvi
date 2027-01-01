import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { authenticate } from '../middleware/auth.js'
import { isUuid } from '../auth/scene-from.js'
import { ProofError } from '../proof/service.js'
import {
  fetchPeerChatBundle,
  getChatOverviewForUser,
  listConversationMessages,
  listConversationsForIdentity,
  openOrCreateConversation,
  registerChatDevice,
  replenishOneTimePrekeys,
  respondToConversation,
  revokeChatDevice,
  searchChatDirectory,
  sendEncryptedMessage,
  subscribeToChatEvents,
  updateChatDeviceVault,
  updateChatSettings,
} from '../proof/chat.js'

const CHAT_RATE_LIMIT = { max: 60, timeWindow: '1 minute' }
const CHAT_SEND_RATE_LIMIT = { max: 120, timeWindow: '1 minute' }
const SSE_PING_MS = 15_000

async function requireInteractiveAccount(request: FastifyRequest, reply: FastifyReply) {
  await authenticate(request, reply)
  if (reply.sent) return
  const u = request.user
  if (!u || u.kind !== 'account' || u.trial || u.guest || u.via || u.viaApiKey || u.readOnlyKey) {
    return reply.status(403).send({
      error: 'account_session_required',
      message: 'Virvi Proof Encrypted Chat requires an interactive Virvi account session',
    })
  }
}

function handleError(err: unknown, reply: FastifyReply) {
  if (err instanceof ProofError) {
    return reply.status(err.statusCode).send({ error: err.code, message: err.message })
  }
  throw err
}

/**
 * Authenticated Virvi Proof Encrypted Chat routes, mounted under `/api/proof/chat` (LIV-358).
 */
export default async function proofChatRoutes(app: FastifyInstance) {
  // Overview of user's identities, active E2EE chat devices, encrypted vaults, and request counts
  app.get('/me', { preHandler: [requireInteractiveAccount], config: { rateLimit: CHAT_RATE_LIMIT } }, async (request, reply) => {
    try {
      return reply.send(await getChatOverviewForUser(request.user.id))
    } catch (err) {
      return handleError(err, reply)
    }
  })

  // Update contact privacy policy (`requests` | `anyone` | `attested_only`)
  app.put<{ Params: { identityId: string }; Body: { contactPolicy?: unknown } }>(
    '/identities/:identityId/settings',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CHAT_RATE_LIMIT } },
    async (request, reply) => {
      try {
        return reply.send(
          await updateChatSettings({
            userId: request.user.id,
            identityId: request.params.identityId,
            contactPolicy: request.body?.contactPolicy,
          }),
        )
      } catch (err) {
        return handleError(err, reply)
      }
    },
  )

  // Register a new Hybrid PQ (X25519 + ML-KEM-768) chat device with a Virvi Proof signed prekey bundle
  app.post<{
    Params: { identityId: string }
    Body: { bundle?: unknown; bundleProof?: unknown; oneTimePrekeys?: unknown; encryptedKeyVault?: unknown }
  }>(
    '/identities/:identityId/devices',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CHAT_RATE_LIMIT } },
    async (request, reply) => {
      try {
        const body = request.body ?? {}
        const result = await registerChatDevice({
          userId: request.user.id,
          identityId: request.params.identityId,
          bundle: body.bundle,
          bundleProof: body.bundleProof,
          oneTimePrekeys: body.oneTimePrekeys,
          encryptedKeyVault: body.encryptedKeyVault,
        })
        return reply.status(201).send(result)
      } catch (err) {
        return handleError(err, reply)
      }
    },
  )

  // Store or update opaque client-encrypted key backup vault for a device
  app.put<{
    Params: { identityId: string; deviceId: string }
    Body: { encryptedKeyVault?: unknown }
  }>(
    '/identities/:identityId/devices/:deviceId/vault',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CHAT_RATE_LIMIT } },
    async (request, reply) => {
      try {
        return reply.send(
          await updateChatDeviceVault({
            userId: request.user.id,
            identityId: request.params.identityId,
            deviceId: request.params.deviceId,
            encryptedKeyVault: request.body?.encryptedKeyVault,
          }),
        )
      } catch (err) {
        return handleError(err, reply)
      }
    },
  )

  // Replenish X25519 one-time prekeys for an active device
  app.post<{
    Params: { identityId: string; deviceId: string }
    Body: { oneTimePrekeys?: unknown }
  }>(
    '/identities/:identityId/devices/:deviceId/prekeys',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CHAT_RATE_LIMIT } },
    async (request, reply) => {
      try {
        return reply.send(
          await replenishOneTimePrekeys({
            userId: request.user.id,
            identityId: request.params.identityId,
            deviceId: request.params.deviceId,
            oneTimePrekeys: request.body?.oneTimePrekeys,
          }),
        )
      } catch (err) {
        return handleError(err, reply)
      }
    },
  )

  // Revoke an active chat device
  app.delete<{ Params: { identityId: string; deviceId: string } }>(
    '/identities/:identityId/devices/:deviceId',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CHAT_RATE_LIMIT } },
    async (request, reply) => {
      try {
        return reply.send(
          await revokeChatDevice({
            userId: request.user.id,
            identityId: request.params.identityId,
            deviceId: request.params.deviceId,
          }),
        )
      } catch (err) {
        return handleError(err, reply)
      }
    },
  )

  // Search verified Virvi Proof directory by @handle, display name, or URN
  app.get<{ Querystring: { q?: string; excludeIdentityId?: string } }>(
    '/directory/search',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CHAT_RATE_LIMIT } },
    async (request, reply) => {
      try {
        return reply.send(await searchChatDirectory(request.query.q ?? '', request.query.excludeIdentityId))
      } catch (err) {
        return handleError(err, reply)
      }
    },
  )

  // Fetch peer's manifest, signed Hybrid PQ prekey bundle, optional one-time prekey, and recent device notice
  app.get<{ Params: { peer: string }; Querystring: { peek?: string } }>(
    '/peers/:peer/bundle',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CHAT_RATE_LIMIT } },
    async (request, reply) => {
      try {
        return reply.send(
          await fetchPeerChatBundle(request.params.peer, {
            consumeOneTimePrekey: request.query.peek !== '1',
          }),
        )
      } catch (err) {
        return handleError(err, reply)
      }
    },
  )

  // List 1:1 conversations and incoming message requests for an owned identity
  app.get<{ Querystring: { identityId?: string } }>(
    '/conversations',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CHAT_RATE_LIMIT } },
    async (request, reply) => {
      try {
        return reply.send(await listConversationsForIdentity(request.user.id, request.query.identityId ?? ''))
      } catch (err) {
        return handleError(err, reply)
      }
    },
  )

  // Open or create a 1:1 conversation (enforcing peer contactPolicy)
  app.post<{ Body: { identityId?: string; peer?: string } }>(
    '/conversations',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CHAT_RATE_LIMIT } },
    async (request, reply) => {
      try {
        const result = await openOrCreateConversation({
          userId: request.user.id,
          myIdentityId: request.body?.identityId ?? '',
          peerHandleOrId: request.body?.peer ?? '',
        })
        return reply.status(result.created ? 201 : 200).send(result)
      } catch (err) {
        return handleError(err, reply)
      }
    },
  )

  // Accept, decline, block, or unblock a conversation
  app.post<{ Params: { id: string }; Body: { identityId?: string; action?: unknown } }>(
    '/conversations/:id/respond',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CHAT_RATE_LIMIT } },
    async (request, reply) => {
      try {
        return reply.send(
          await respondToConversation({
            userId: request.user.id,
            myIdentityId: request.body?.identityId ?? '',
            conversationId: request.params.id,
            action: request.body?.action,
          }),
        )
      } catch (err) {
        return handleError(err, reply)
      }
    },
  )

  // List opaque encrypted messages in a conversation
  app.get<{ Params: { id: string }; Querystring: { identityId?: string; before?: string; limit?: string } }>(
    '/conversations/:id/messages',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CHAT_RATE_LIMIT } },
    async (request, reply) => {
      try {
        const limit = request.query.limit ? Number(request.query.limit) : undefined
        return reply.send(
          await listConversationMessages({
            userId: request.user.id,
            myIdentityId: request.query.identityId ?? '',
            conversationId: request.params.id,
            before: request.query.before,
            limit: Number.isFinite(limit) ? limit : undefined,
          }),
        )
      } catch (err) {
        return handleError(err, reply)
      }
    },
  )

  // Send an opaque E2EE encrypted message (standard deniable OR Proof-signed OR Live Proof challenge/response)
  app.post<{
    Params: { id: string }
    Body: {
      identityId?: string
      messageId?: unknown
      senderDeviceId?: unknown
      recipientDeviceId?: unknown
      messageKind?: unknown
      hasProofSignature?: unknown
      envelopeJson?: unknown
      senderCopyJson?: unknown
    }
  }>(
    '/conversations/:id/messages',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CHAT_SEND_RATE_LIMIT } },
    async (request, reply) => {
      try {
        const body = request.body ?? {}
        const result = await sendEncryptedMessage({
          userId: request.user.id,
          myIdentityId: body.identityId ?? '',
          conversationId: request.params.id,
          messageId: body.messageId,
          senderDeviceId: body.senderDeviceId,
          recipientDeviceId: body.recipientDeviceId,
          messageKind: body.messageKind,
          hasProofSignature: body.hasProofSignature,
          envelopeJson: body.envelopeJson,
          senderCopyJson: body.senderCopyJson,
        })
        return reply.status(201).send(result)
      } catch (err) {
        return handleError(err, reply)
      }
    },
  )

  // Real-time Server-Sent Events stream for encrypted chat messages & request updates
  app.get<{ Querystring: { identityId?: string } }>(
    '/stream',
    { preHandler: [requireInteractiveAccount] },
    async (request, reply) => {
      const identityId = request.query.identityId ?? ''
      if (!isUuid(identityId)) {
        return reply.status(400).send({ error: 'invalid_identity_id', message: 'Valid identityId is required' })
      }
      // Verify the authenticated user owns this identity before opening the SSE stream
      const overview = await getChatOverviewForUser(request.user.id)
      if (!overview.identities.some((i) => i.id === identityId)) {
        return reply.status(404).send({ error: 'identity_not_found', message: 'Virvi Proof identity not found' })
      }

      const headers: Record<string, string | number | string[]> = {}
      for (const [k, v] of Object.entries(reply.getHeaders())) {
        if (v !== undefined) headers[k] = v as string | number | string[]
      }
      const origin = request.headers.origin
      if (origin && headers['access-control-allow-origin'] === undefined && !/[\r\n\x00-\x1f\x7f]/.test(origin)) {
        try {
          const u = new URL(origin)
          if ((u.protocol === 'http:' || u.protocol === 'https:') && u.origin === origin) {
            headers['access-control-allow-origin'] = origin
            headers.vary = 'Origin'
          }
        } catch {
          // ignore malformed origin
        }
      }
      headers['content-type'] = 'text/event-stream'
      headers['cache-control'] = 'no-cache, no-store, no-transform'
      headers['x-content-type-options'] = 'nosniff'
      headers['x-accel-buffering'] = 'no'
      delete headers['content-length']

      reply.hijack()
      const raw = reply.raw
      raw.writeHead(200, headers)

      const open = () => !raw.writableEnded && !raw.destroyed
      const writeEvent = (data: unknown) => {
        if (open()) raw.write(`data: ${JSON.stringify(data)}\n\n`)
      }

      writeEvent({ type: 'connected', identityId, timestamp: new Date().toISOString() })

      const ping = setInterval(() => {
        if (open()) raw.write(': ping\n\n')
      }, SSE_PING_MS)
      ping.unref?.()

      const unsubscribe = await subscribeToChatEvents(identityId, (ev) => writeEvent(ev))

      const cleanup = () => {
        clearInterval(ping)
        void unsubscribe()
      }
      raw.on('close', cleanup)
      request.raw.on('aborted', cleanup)
    },
  )
}
