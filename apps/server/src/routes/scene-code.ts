import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { authenticate } from '../middleware/auth.js'
import { getSceneAccess, hasScope } from '../auth/permissions.js'
import { checkedActor, isAdminRequest } from '../auth/admin.js'
import { isUuid } from '../auth/scene-from.js'
import { db } from '../db/connection.js'
import { scenes } from '../db/schema.js'
import { eq } from 'drizzle-orm'
import { currentCode, getVersion, listVersions, saveVersion, SceneCodeError, versionView } from '../scene-code/versions.js'
import { activePreviews, endPreview, previewsAvailable, previewView, startPreview } from '../scene-code/preview.js'

/**
 * A scene's own code (LIV-256). SCENE_CODE_AUDIENCE: 'admins' (the default, while previews and deploys are built) or
 * 'editors' (anyone who may edit the scene).
 */
export const sceneCodeAudience = (): 'admins' | 'editors' => (process.env.SCENE_CODE_AUDIENCE?.trim() === 'editors' ? 'editors' : 'admins')

async function allowed(request: FastifyRequest, reply: FastifyReply, sceneId: string): Promise<boolean> {
  const u = request.user as { id?: string; guest?: boolean; kind?: string; viaApiKey?: boolean; readOnlyKey?: boolean; via?: string }
  if (!u?.id || u.guest || u.kind === 'scene' || u.viaApiKey || u.readOnlyKey || u.via) {
    reply.status(403).send({ error: 'forbidden' })
    return false
  }
  if (!isUuid(sceneId)) { reply.status(404).send({ error: 'not_found' }); return false }
  const access = await getSceneAccess(await checkedActor(request.user), sceneId)
  if (!hasScope(access, 'scene.edit')) { reply.status(access.level === 'none' ? 404 : 403).send({ error: access.level === 'none' ? 'not_found' : 'forbidden' }); return false }
  if (sceneCodeAudience() === 'admins' && !(await isAdminRequest(request))) { reply.status(403).send({ error: 'not_yet', message: 'Scene code is being tried out by Virvi first.' }); return false }
  return true
}

export default async function sceneCodeRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authenticate)
  app.addHook('onSend', async (_request, reply, payload) => {
    if (!reply.getHeader('Cache-Control')) reply.header('Cache-Control', 'private, no-store')
    return payload
  })

  app.get<{ Params: { sceneId: string } }>('/api/scenes/:sceneId/code', async (request, reply) => {
    if (!(await allowed(request, reply, request.params.sceneId))) return
    return currentCode(request.params.sceneId)
  })

  app.get<{ Params: { sceneId: string } }>('/api/scenes/:sceneId/code/versions', async (request, reply) => {
    if (!(await allowed(request, reply, request.params.sceneId))) return
    return { versions: (await listVersions(request.params.sceneId)).map((r) => versionView(r, false)) }
  })

  app.get<{ Params: { sceneId: string; version: string } }>('/api/scenes/:sceneId/code/versions/:version', async (request, reply) => {
    if (!(await allowed(request, reply, request.params.sceneId))) return
    const n = Number(request.params.version)
    const r = Number.isInteger(n) && n > 0 ? await getVersion(request.params.sceneId, n) : null
    if (!r) return reply.status(404).send({ error: 'not_found' })
    return { version: versionView(r) }
  })

  // `wait`: answer once the build is done (the Assistant reads its errors and fixes them). `author: 'assistant'` labels a
  // version the Assistant wrote; it's only a label.
  app.post<{ Params: { sceneId: string }; Body: { files?: unknown; message?: unknown; wait?: unknown; author?: unknown } }>('/api/scenes/:sceneId/code', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (request, reply) => {
    if (!(await allowed(request, reply, request.params.sceneId))) return
    try {
      const saved = await saveVersion(request.params.sceneId, {
        files: request.body?.files, message: request.body?.message, authorId: request.user.id,
        authorKind: request.body?.author === 'assistant' ? 'assistant' : 'person',
      }, { waitForBuild: request.body?.wait === true })
      return reply.status(201).send(saved)
    } catch (e) {
      if (e instanceof SceneCodeError) return reply.status(e.status).send({ error: e.code, message: e.message, problems: e.problems })
      throw e
    }
  })

  // ── Previews (LIV-256): one at a time per scene, each its own short-lived Fly app serving the built files ──
  app.get<{ Params: { sceneId: string } }>('/api/scenes/:sceneId/code/previews', async (request, reply) => {
    if (!(await allowed(request, reply, request.params.sceneId))) return
    return { available: previewsAvailable(), previews: (await activePreviews(request.params.sceneId)).map(previewView) }
  })

  app.post<{ Params: { sceneId: string; version: string } }>('/api/scenes/:sceneId/code/versions/:version/preview', { config: { rateLimit: { max: 6, timeWindow: '10 minutes' } } }, async (request, reply) => {
    if (!(await allowed(request, reply, request.params.sceneId))) return
    const n = Number(request.params.version)
    if (!Number.isInteger(n) || n < 1) return reply.status(404).send({ error: 'not_found' })
    try {
      return reply.status(201).send({ preview: previewView(await startPreview(request.params.sceneId, n, request.user.id)) })
    } catch (e) {
      if (e instanceof SceneCodeError) return reply.status(e.status).send({ error: e.code, message: e.message })
      throw e
    }
  })

  app.delete<{ Params: { sceneId: string; previewId: string } }>('/api/scenes/:sceneId/code/previews/:previewId', async (request, reply) => {
    if (!(await allowed(request, reply, request.params.sceneId))) return
    const row = (await activePreviews(request.params.sceneId)).find((p) => p.id === request.params.previewId)
    if (!row) return reply.status(404).send({ error: 'not_found' })
    await endPreview(row)
    return reply.status(204).send()
  })

  // ── Which version deploys (LIV-256): its bundle replaces the runtime's bin/index.js at the next deploy; null: none ──
  app.post<{ Params: { sceneId: string }; Body: { version?: unknown } }>('/api/scenes/:sceneId/code/live', async (request, reply) => {
    if (!(await allowed(request, reply, request.params.sceneId))) return
    const v = request.body?.version
    if (v !== null && !(typeof v === 'number' && Number.isInteger(v) && v > 0)) return reply.status(400).send({ error: 'bad_version', message: 'Send a version number, or null for no code.' })
    if (v !== null) {
      const row = await getVersion(request.params.sceneId, v)
      if (!row) return reply.status(404).send({ error: 'not_found', message: "That version doesn't exist." })
      if (row.buildStatus !== 'ok' || !row.bundleKey) return reply.status(409).send({ error: 'not_built', message: 'Only a version that built can deploy.' })
    }
    await db.update(scenes).set({ codeVersion: v, updatedAt: new Date() }).where(eq(scenes.id, request.params.sceneId))
    return { live: v }
  })
}
