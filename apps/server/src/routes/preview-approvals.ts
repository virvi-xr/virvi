/**
 * Dashboard approval of a Decentraland local preview (a preview asks, a scene owner approves for 24 hours).
 *
 *   POST   /api/preview/requests                          - A local preview asks (Decentraland signed fetch); returns the approve link
 *   GET    /api/preview/requests/:code                    - Approval page info (signed-in Virvi account)
 *   POST   /api/preview/requests/:code/approve            - Approve if the account may edit the scene and owns the wallet
 *   GET    /api/scenes/:sceneId/preview-approvals         - The scene's live approvals (edit access)
 *   DELETE /api/scenes/:sceneId/preview-approvals/:id     - Revoke one (edit access)
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { eq } from 'drizzle-orm'
import { normalizePairingCode } from '@virvixr/shared'
import { config } from '../config.js'
import { db } from '../db/connection.js'
import { scenes } from '../db/schema.js'
import { authenticate } from '../middleware/auth.js'
import { verifyDclSceneRequest } from '../middleware/dcl-auth.js'
import { actorFromClaims } from '../auth/actor.js'
import { getSceneAccess, roleForAccess } from '../auth/permissions.js'
import { isUuid } from '../auth/scene-from.js'
import { isLocalPreviewRealm } from '../auth/official-realms.js'
import { verifiedWalletsOf } from '../analytics/claims.js'
import { recordSceneActivity } from '../scenes/activity.js'
import { approvePreview, listPreviewApprovals, PreviewError, previewRequestByCode, revokePreviewApproval, startPreviewRequest } from '../preview/approvals.js'
import { requireAccountSession } from './second-life.js'
import { withRawJson } from '../http/raw-json.js'

async function liveScene(sceneId: string) {
  if (!isUuid(sceneId)) return null
  const [scene] = await db.select({ id: scenes.id, name: scenes.name, deletedAt: scenes.deletedAt }).from(scenes).where(eq(scenes.id, sceneId)).limit(1)
  return scene && !scene.deletedAt ? scene : null
}

/** The caller's edit role on a scene, or a reply already sent. */
async function editRole(request: FastifyRequest, reply: FastifyReply, sceneId: string) {
  const scene = await liveScene(sceneId)
  if (!scene) {
    void reply.status(404).send({ error: 'scene_not_found' })
    return null
  }
  const role = roleForAccess(await getSceneAccess(actorFromClaims(request.user), scene.id))
  if (!role) {
    void reply.status(403).send({ error: 'no_access' })
    return null
  }
  return { scene, role }
}

export default async function previewApprovalRoutes(app: FastifyInstance) {
  withRawJson(app)
  app.addHook('onSend', async (_request, reply, payload) => {
    if (!reply.getHeader('Cache-Control')) reply.header('Cache-Control', 'private, no-store')
    return payload
  })

  app.post('/api/preview/requests', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (request, reply) => {
    let signed: Awaited<ReturnType<typeof verifyDclSceneRequest>>
    try {
      signed = await verifyDclSceneRequest(
        request.method,
        request.url.split('?')[0],
        request.headers as Record<string, string | string[] | undefined>,
        ((request as { rawBody?: string }).rawBody) ?? null,
        { allowUnsignedBody: true },
      )
    } catch {
      return reply.status(401).send({ error: 'unauthorized' })
    }
    if (!isLocalPreviewRealm(signed.scene)) return reply.status(403).send({ error: 'preview_only' })
    if (signed.scene.isGuest) return reply.status(403).send({ error: 'guest' })

    // The body's sceneId may be unsigned (web explorer): safe, since the wallet and signed scene id are what the request is bound to,
    // and nothing happens until a dashboard Approve shows the owner the scene's name.
    const sceneId = (request.body as { sceneId?: unknown } | null | undefined)?.sceneId
    if (typeof sceneId !== 'string' || !isUuid(sceneId)) return reply.status(400).send({ error: 'invalid_request' })

    let started: Awaited<ReturnType<typeof startPreviewRequest>>
    try {
      started = await startPreviewRequest({ sceneId, wallet: signed.wallet, signedSceneId: signed.scene.sceneId })
    } catch (err) {
      if (err instanceof PreviewError) return reply.status(err.status).send({ error: err.code })
      throw err
    }
    const { code, expiresAt } = started
    return reply.status(201).send({ approveUrl: `${config.webAppUrl}/pair/preview/${code}`, expiresAt: expiresAt.toISOString() })
  })

  app.get('/api/preview/requests/:code', { preHandler: [authenticate, requireAccountSession] }, async (request, reply) => {
    const code = normalizePairingCode(String((request.params as { code?: string }).code ?? ''))
    const row = code ? await previewRequestByCode(code) : null
    const scene = row ? await liveScene(row.sceneId) : null
    if (!row || !scene) return reply.status(404).send({ error: 'code_not_found' })

    const role = roleForAccess(await getSceneAccess(actorFromClaims(request.user), scene.id))
    const linked = role ? (await verifiedWalletsOf(request.user.id)).includes(row.wallet.toLowerCase()) : false
    const reason = !role ? 'no_access' : !linked ? 'wallet_not_linked' : null
    return reply.send({
      // Anyone signed in with the code reaches this: the scene's name only for an account that can edit it
      scene: { id: scene.id, name: reason === 'no_access' ? null : scene.name },
      label: row.label,
      wallet: row.wallet,
      canApprove: reason === null,
      reason,
      hours: 24,
    })
  })

  app.post(
    '/api/preview/requests/:code/approve',
    { preHandler: [authenticate, requireAccountSession], config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const code = normalizePairingCode(String((request.params as { code?: string }).code ?? ''))
      const row = code ? await previewRequestByCode(code) : null
      const scene = row ? await liveScene(row.sceneId) : null
      if (!code || !row || !scene) return reply.status(404).send({ error: 'code_not_found' })

      const role = roleForAccess(await getSceneAccess(actorFromClaims(request.user), scene.id))
      if (!role) return reply.status(403).send({ error: 'no_access' })
      if (!(await verifiedWalletsOf(request.user.id)).includes(row.wallet.toLowerCase())) return reply.status(403).send({ error: 'wallet_not_linked' })

      let approval: Awaited<ReturnType<typeof approvePreview>>
      try {
        approval = await approvePreview({ code, userId: request.user.id, role })
      } catch (err) {
        if (err instanceof PreviewError) return reply.status(err.status).send({ error: err.code })
        throw err
      }
      await recordSceneActivity(
        scene.id,
        { userId: request.user.id, wallet: null, via: 'preview' },
        'preview.approved',
        { type: 'preview', id: approval.id, name: approval.label },
        { wallet: approval.wallet, role },
      )
      return reply.send({ approval: { id: approval.id, expiresAt: approval.expiresAt!.toISOString() } })
    },
  )

  app.get('/api/scenes/:sceneId/preview-approvals', { preHandler: [authenticate, requireAccountSession] }, async (request, reply) => {
    const allowed = await editRole(request, reply, String((request.params as { sceneId?: string }).sceneId ?? ''))
    if (!allowed) return reply
    const rows = await listPreviewApprovals(allowed.scene.id)
    return reply.send({
      approvals: rows.map((r) => ({
        id: r.id,
        label: r.label,
        wallet: r.wallet,
        role: r.role,
        approvedAt: r.approvedAt!.toISOString(),
        expiresAt: r.expiresAt!.toISOString(),
        lastSeenAt: r.lastSeenAt ? r.lastSeenAt.toISOString() : null,
      })),
    })
  })

  app.delete('/api/scenes/:sceneId/preview-approvals/:id', { preHandler: [authenticate, requireAccountSession] }, async (request, reply) => {
    const params = request.params as { sceneId?: string; id?: string }
    const allowed = await editRole(request, reply, String(params.sceneId ?? ''))
    if (!allowed) return reply
    const id = String(params.id ?? '')
    if (!isUuid(id) || !(await revokePreviewApproval(id, allowed.scene.id))) return reply.status(404).send({ error: 'not_found' })
    await recordSceneActivity(allowed.scene.id, { userId: request.user.id, wallet: null, via: 'preview' }, 'preview.revoked', { type: 'preview', id })
    return reply.status(204).send()
  })
}
