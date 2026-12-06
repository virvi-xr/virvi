import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { eq } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { sceneCodeVersions } from '../db/schema.js'
import { buildTokenMatches } from '../services/import/build-runner.js'
import { finishFailed, finishOk, problemsFromLog, sourceZip } from '../scene-code/remote-build.js'
import { takePreviewSource } from '../scene-code/preview.js'

/**
 * The scene-builder box's side for scene code builds (LIV-256): the same wire contract as Scene Import
 * (apps/scene-builder/README.md). Its one-build token reaches only its own version and only while the build is
 * pending; the result or the failure report spends it, so a box can answer once. No user token or rate limit applies.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const RESULT_LIMIT = 20 * 1024 * 1024
const FAILED_LOG_LIMIT = 256 * 1024

type Row = typeof sceneCodeVersions.$inferSelect
declare module 'fastify' {
  interface FastifyRequest {
    codeBuild?: Row
  }
}

async function buildAuth(request: FastifyRequest, reply: FastifyReply) {
  const { id } = request.params as { id?: string }
  const auth = request.headers.authorization
  const token = auth?.startsWith('Bearer ') ? auth.slice(7) : ''
  const [row] = token && token.length <= 512 && id && UUID.test(id)
    ? await db.select().from(sceneCodeVersions).where(eq(sceneCodeVersions.id, id))
    : []
  if (!row || !buildTokenMatches(token, row.buildTokenHash)) return reply.status(401).send({ error: 'invalid_build_token' })
  request.codeBuild = row
}

export default async function sceneCodeBuildRoutes(app: FastifyInstance) {
  // A preview machine's one fetch of its version's built files (LIV-256): the one-preview token is the auth, spent on use
  app.get<{ Params: { id: string } }>('/api/scene-code/preview/:id/source', { config: { rateLimit: false }, schema: { hide: true } }, async (request, reply) => {
    const auth = request.headers.authorization
    const token = auth?.startsWith('Bearer ') ? auth.slice(7) : ''
    if (!UUID.test(request.params.id) || !token || token.length > 512) {
      return reply.status(401).send({ error: 'invalid_preview_token' })
    }
    const src = await takePreviewSource(request.params.id, token)
    if (!src) return reply.status(401).send({ error: 'invalid_preview_token' })
    return reply.header('Cache-Control', 'no-store').send(src)
  })

  await app.register(async (scope) => {
    scope.addHook('onRequest', buildAuth)
    scope.addHook('onSend', async (_request, reply) => {
      if (!reply.getHeader('Cache-Control')) reply.header('Cache-Control', 'no-store')
    })
    scope.removeAllContentTypeParsers()
    scope.addContentTypeParser('application/zip', { parseAs: 'buffer', bodyLimit: RESULT_LIMIT }, (_req, body, done) => done(null, body))
    scope.addContentTypeParser('text/plain', { parseAs: 'string', bodyLimit: FAILED_LOG_LIMIT }, (_req, body, done) => done(null, body))
    const opts = { config: { rateLimit: false }, schema: { hide: true } } as const

    scope.get('/api/scene-code/build/:id/source', opts, async (request, reply) => {
      return reply.header('Cache-Control', 'no-store').type('application/zip').send(sourceZip(request.codeBuild!.files))
    })

    scope.post('/api/scene-code/build/:id/result', { ...opts, bodyLimit: RESULT_LIMIT }, async (request, reply) => {
      if (!Buffer.isBuffer(request.body)) return reply.status(400).send({ error: 'invalid_body' })
      const row = request.codeBuild!
      const r = await finishOk(row.id, row.buildTokenHash!, request.body)
      if (!r.ok) {
        await finishFailed(row.id, row.buildTokenHash!, [{ file: null, line: null, column: null, message: `The build's result was refused: ${r.reason}` }])
        return reply.status(422).send({ error: 'result_refused', reason: r.reason })
      }
      return reply.status(204).send()
    })

    scope.post('/api/scene-code/build/:id/failed', { ...opts, bodyLimit: FAILED_LOG_LIMIT }, async (request, reply) => {
      const row = request.codeBuild!
      await finishFailed(row.id, row.buildTokenHash!, problemsFromLog(String(request.body ?? '')))
      return reply.status(204).send()
    })
  })
}
