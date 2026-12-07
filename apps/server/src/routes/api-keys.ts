import type { FastifyInstance } from 'fastify'
import { eq, and, isNull, sql } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { apiKeys, organizations, orgMembers } from '../db/schema.js'
import { authenticate, isReadOnlyKey, keySceneIds } from '../middleware/auth.js'
import { getSceneAccess } from '../auth/permissions.js'
import { callsOfKey } from '../mcp/calls.js'
import { issueApiKey } from '../oauth/keys.js'
import { actorFromClaims } from '../auth/actor.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_API_KEYS_PER_USER = 50

interface CreateKeyBody {
  name: string
  /** 'read' makes a read-only key (LIV-170); 'full' (the default) acts as the account. */
  access?: 'read' | 'full'
  /** Limit the key to these scenes (LIV-170): it can't be used for anything else. Each must be one the account can edit or view. */
  sceneIds?: string[]
  orgId?: string
  expiresAt?: string // ISO date string
}

interface DeleteKeyParams {
  keyId: string
}

/** The session's org when it's still there (LIV-83: a deleted organization is no context for a new key). */
async function liveOrg(orgId: string | null | undefined): Promise<string | null> {
  if (!orgId) return null
  const [org] = await db.select({ id: organizations.id }).from(organizations).where(and(eq(organizations.id, orgId), isNull(organizations.deletedAt)))
  return org?.id ?? null
}

export default async function apiKeyRoutes(app: FastifyInstance) {
  app.addHook('onSend', async (_request, reply, payload) => {
    if (!reply.getHeader('Cache-Control')) reply.header('Cache-Control', 'private, no-store')
    return payload
  })

  // ── POST /api/keys — Create a new API key ───────────────────────────────
  // A key acts as its account, no wider: full access, or read-only (LIV-170, refused every write). A key session can't mint more keys.
  // and a key session cannot mint more keys.

  app.post<{ Body: CreateKeyBody }>(
    '/api/keys',
    { preHandler: [authenticate], config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const body = (request.body ?? {}) as Partial<CreateKeyBody>
      const rawName = body.name
      const orgId = body.orgId
      const expiresAt = body.expiresAt
      const access = body.access ?? 'full'
      if (access !== 'read' && access !== 'full') return reply.status(400).send({ error: "access must be 'read' or 'full'" })
      const rawScenes = body.sceneIds
      let sceneIds: string[] = []
      if (rawScenes !== undefined) {
        if (!Array.isArray(rawScenes) || rawScenes.length > 50 || !rawScenes.every((x) => typeof x === 'string' && UUID.test(x))) {
          return reply.status(400).send({ error: 'sceneIds must be a list of up to 50 scene ids' })
        }
        sceneIds = [...new Set(rawScenes)]
        // Only scenes the account can open: a key never names someone else's scene
        for (const sceneId of sceneIds) {
          if ((await getSceneAccess(actorFromClaims(request.user), sceneId)).level === 'none') return reply.status(404).send({ error: 'scene_not_found', message: 'One of those scenes was not found.' })
        }
      }

      if (request.user.viaApiKey || request.user.via || request.user.guest || request.user.trial || request.user.kind !== 'account') {
        return reply.status(403).send({ error: 'API keys cannot create API keys' })
      }

      if (typeof rawName === 'string' && /[\x00-\x1f\x7f]/.test(rawName)) {
        return reply.status(400).send({ error: 'name cannot contain control characters' })
      }
      const name = typeof rawName === 'string' ? rawName.trim() : ''
      if (!name || name.length > 120) {
        return reply.status(400).send({ error: 'name is required (1–120 characters)' })
      }

      let parsedExpiresAt: Date | null = null
      if (expiresAt !== undefined && expiresAt !== null && expiresAt !== '') {
        if (typeof expiresAt !== 'string') {
          return reply.status(400).send({ error: 'expiresAt must be an ISO date string' })
        }
        const dt = new Date(expiresAt)
        if (Number.isNaN(dt.getTime()) || dt.getTime() <= Date.now()) {
          return reply.status(400).send({ error: 'expiresAt must be a valid future date' })
        }
        parsedExpiresAt = dt
      }

      if (orgId !== undefined && orgId !== null && orgId !== '') {
        if (typeof orgId !== 'string' || !UUID.test(orgId)) {
          return reply.status(400).send({ error: 'Not a member of that organization' })
        }
        const [member] = await db
          .select({ id: orgMembers.userId })
          .from(orgMembers)
          .innerJoin(organizations, eq(organizations.id, orgMembers.orgId))
          .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, request.user.id), isNull(organizations.deletedAt)))
        if (!member) return reply.status(400).send({ error: 'Not a member of that organization' })
      }

      const resolvedOrgId = (typeof orgId === 'string' && orgId) ? orgId : (await liveOrg(request.user.orgId))
      const issued = await db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`api_keys:${request.user.id}`}))`)
        const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(apiKeys).where(eq(apiKeys.userId, request.user.id))
        if (n >= MAX_API_KEYS_PER_USER) return null
        return issueApiKey({
          userId: request.user.id,
          orgId: resolvedOrgId,
          name, access, sceneIds,
          expiresAt: parsedExpiresAt,
        }, tx)
      })
      if (!issued) {
        return reply.status(409).send({ error: 'too_many_keys', message: `You can have at most ${MAX_API_KEYS_PER_USER} API keys.` })
      }
      const { apiKey, rawKey } = issued

      return reply
        .header('Cache-Control', 'no-store')
        .header('Pragma', 'no-cache')
        .status(201)
        .send({
          id: apiKey.id,
          name: apiKey.name,
          key: rawKey, // returned ONCE — not stored
          keyPrefix: apiKey.keyPrefix,
          expiresAt: apiKey.expiresAt,
          createdAt: apiKey.createdAt,
          access,
          sceneIds,
        })
    },
  )

  // ── GET /api/keys — List user's API keys ────────────────────────────────

  app.get(
    '/api/keys',
    { preHandler: [authenticate] },
    async (request, reply) => {
      if (request.user.viaApiKey || request.user.readOnlyKey || request.user.via || request.user.guest || request.user.trial || request.user.kind !== 'account') {
        return reply.status(403).send({ error: 'API keys cannot list API keys' })
      }
      const keys = await db
        .select({
          id: apiKeys.id,
          name: apiKeys.name,
          keyPrefix: apiKeys.keyPrefix,
          lastUsedAt: apiKeys.lastUsedAt,
          expiresAt: apiKeys.expiresAt,
          createdAt: apiKeys.createdAt,
          scopes: apiKeys.scopes,
          oauthClientId: apiKeys.oauthClientId,
        })
        .from(apiKeys)
        .where(eq(apiKeys.userId, request.user.id))

      return reply.send({ keys: keys.map(({ scopes, ...k }) => ({ ...k, access: isReadOnlyKey(scopes) ? 'read' : 'full', sceneIds: keySceneIds(scopes) ?? [] })) })
    },
  )

  // ── GET /api/keys/:keyId/calls — a key's recent MCP tool calls (LIV-170) ──

  app.get<{ Params: { keyId: string } }>('/api/keys/:keyId/calls', { preHandler: [authenticate] }, async (request, reply) => {
    if (request.user.viaApiKey || request.user.readOnlyKey || request.user.via || request.user.guest || request.user.trial || request.user.kind !== 'account') {
      return reply.status(403).send({ error: 'API keys cannot view API key audit logs' })
    }
    if (!UUID.test(request.params.keyId)) return reply.status(404).send({ error: 'API key not found' })
    const calls = await callsOfKey(request.user.id, request.params.keyId)
    if (!calls) return reply.status(404).send({ error: 'API key not found' })
    return reply.send({ calls })
  })

  // ── DELETE /api/keys/:keyId — Delete an API key ─────────────────────────

  app.delete<{ Params: DeleteKeyParams }>(
    '/api/keys/:keyId',
    { preHandler: [authenticate] },
    async (request, reply) => {
      if (request.user.viaApiKey || request.user.readOnlyKey || request.user.via || request.user.guest || request.user.trial || request.user.kind !== 'account') {
        return reply.status(403).send({ error: 'API keys cannot delete API keys' })
      }
      const { keyId } = request.params
      if (!UUID.test(keyId)) return reply.status(404).send({ error: 'API key not found' })

      const [deleted] = await db
        .delete(apiKeys)
        .where(and(eq(apiKeys.id, keyId), eq(apiKeys.userId, request.user.id)))
        .returning()

      if (!deleted) {
        return reply.status(404).send({ error: 'API key not found' })
      }

      return reply.send({ message: 'API key deleted' })
    },
  )
}
