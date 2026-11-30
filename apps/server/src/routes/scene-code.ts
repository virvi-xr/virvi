import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { authenticate } from '../middleware/auth.js'
import { actorFromClaims } from '../auth/actor.js'
import { getSceneAccess, hasScope } from '../auth/permissions.js'
import { isAdminRequest } from '../auth/admin.js'
import { isUuid } from '../auth/scene-from.js'
import { currentCode, getVersion, listVersions, saveVersion, SceneCodeError, versionView } from '../scene-code/versions.js'

/**
 * A scene's own code (LIV-256). SCENE_CODE_AUDIENCE: 'admins' (the default, while previews and deploys are built) or
 * 'editors' (anyone who may edit the scene).
 */
export const sceneCodeAudience = (): 'admins' | 'editors' => (process.env.SCENE_CODE_AUDIENCE?.trim() === 'editors' ? 'editors' : 'admins')

async function allowed(request: FastifyRequest, reply: FastifyReply, sceneId: string): Promise<boolean> {
  if (!isUuid(sceneId)) { reply.status(404).send({ error: 'not_found' }); return false }
  const access = await getSceneAccess(actorFromClaims(request.user), sceneId)
  if (!hasScope(access, 'scene.edit')) { reply.status(access.level === 'none' ? 404 : 403).send({ error: access.level === 'none' ? 'not_found' : 'forbidden' }); return false }
  if (sceneCodeAudience() === 'admins' && !(await isAdminRequest(request))) { reply.status(403).send({ error: 'not_yet', message: 'Scene code is being tried out by Virvi first.' }); return false }
  return true
}

export default async function sceneCodeRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authenticate)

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
}
